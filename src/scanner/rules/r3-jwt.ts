import traverse, { type NodePath } from "@babel/traverse";
import * as t from "@babel/types";
import { Finding, RuleDefinition } from "@/types/findings";
import { ParsedFile } from "../parser/parse";
import { makeFinding } from "../findings/factory";
import { Rule } from "./types";
import { memberChainToString, unwrapExpression } from "../analysis/ast-utils";

export const R3_DEFINITION: RuleDefinition = {
  id: "R3",
  name: "Unsafe JWT Handling",
  cwe: "CWE-347",
  severity: "High",
  description: "Unverified JWT data is used in an authentication or authorization decision instead of verified data.",
};

const AUTHZ_PROPERTY_PATTERN = /^(role|roles|isAdmin|admin|permission|permissions|authorization|scope|userId|user_id|id|sub)$/i;
const AUTHZ_CALL_PATTERN = /^(authorize|authorizeRequest|checkPermission|hasPermission|assertAuthorized|requireRole|requirePermission|can|canAccess|isAllowed)$/i;

function addFinding(file: ParsedFile, line: number, status: "match" | "review", confidence: "high" | "medium", evidence: string[]): Finding {
  return makeFinding({
    file: file.path,
    line,
    ruleId: "R3",
    ruleName: R3_DEFINITION.name,
    severity: R3_DEFINITION.severity,
    cwe: R3_DEFINITION.cwe,
    status,
    confidence,
    evidence,
    issue: "Unverified JWT data used for authorization",
    source: file.source,
  });
}

function isJwtMethod(pathOrCall: NodePath<t.CallExpression> | t.CallExpression, method: "decode" | "verify"): boolean {
  const call = "node" in (pathOrCall as object)
    ? (pathOrCall as NodePath<t.CallExpression>).node
    : pathOrCall as t.CallExpression;
  const callee = unwrapExpression(call.callee);
  if (!t.isMemberExpression(callee) && !t.isOptionalMemberExpression(callee)) return false;
  if (!t.isIdentifier(callee.property) || callee.property.name !== method) return false;
  const object = unwrapExpression(callee.object);
  return t.isIdentifier(object) && /jwt|token/i.test(object.name);
}

function isJwtDecode(path: NodePath<t.CallExpression>): boolean {
  return isJwtMethod(path, "decode");
}

function isJwtVerifyCall(call: t.CallExpression): boolean {
  return isJwtMethod(call, "verify");
}

function isJwtDecodeCall(call: t.CallExpression): boolean {
  return isJwtMethod(call, "decode");
}

function expressionKey(file: ParsedFile, expression: t.Node | null | undefined): string {
  if (!expression) return "";
  const unwrapped = unwrapExpression(expression);
  if (t.isIdentifier(unwrapped)) return `id:${unwrapped.name}`;
  const chain = memberChainToString(unwrapped);
  if (chain) return `chain:${chain}`;
  return `source:${file.source.slice(unwrapped.start ?? 0, unwrapped.end ?? 0)}`;
}

function sameToken(file: ParsedFile, decodeArg: t.Node, verifyArg: t.Node | null | undefined): boolean {
  if (!verifyArg) return false;
  const keyA = expressionKey(file, decodeArg);
  const keyB = expressionKey(file, verifyArg);
  return Boolean(keyA && keyA === keyB);
}

function isInScope(path: NodePath, scopeNode: t.Node): boolean {
  if (t.isProgram(scopeNode)) return path.getFunctionParent() == null;
  return path.getFunctionParent()?.node === scopeNode;
}

function getMemberPropertyName(node: t.MemberExpression | t.OptionalMemberExpression): string | null {
  if (!node.computed && t.isIdentifier(node.property)) return node.property.name;
  if (t.isStringLiteral(node.property)) return node.property.value;
  return null;
}

function getIdentifierRoot(node: t.Node): string | null {
  const unwrapped = unwrapExpression(node);
  if (t.isIdentifier(unwrapped)) return unwrapped.name;
  if (t.isMemberExpression(unwrapped) || t.isOptionalMemberExpression(unwrapped)) {
    return getIdentifierRoot(unwrapped.object);
  }
  return null;
}

function getCalleeName(callee: t.Node): string {
  if (t.isIdentifier(callee)) return callee.name;
  if (t.isMemberExpression(callee) && t.isIdentifier(callee.property)) return callee.property.name;
  return "";
}

type ReachEvent = {
  start: number;
  name: string;
  state: "decoded" | "verified" | "unknown";
  sourceName?: string;
};

export const r3JwtRule: Rule = {
  definition: R3_DEFINITION,

  analyze(file: ParsedFile): Finding[] {
    const findings: Finding[] = [];
    const seen = new Set<string>();

    traverse(file.ast, {
      CallExpression(path) {
        if (!isJwtDecode(path)) return;

        const decodeArg = path.node.arguments[0];
        if (!decodeArg || t.isSpreadElement(decodeArg)) return;
        const line = path.node.loc?.start.line ?? 0;

        let decodedVar: string | null = null;
        let current: NodePath = path;
        while (current.parentPath && (
          t.isTSAsExpression(current.parent) ||
          t.isTSNonNullExpression(current.parent) ||
          t.isTSSatisfiesExpression(current.parent) ||
          t.isParenthesizedExpression(current.parent)
        )) {
          current = current.parentPath;
        }

        const parent = current.parentPath?.node;
        if (t.isVariableDeclarator(parent) && t.isIdentifier(parent.id)) {
          decodedVar = parent.id.name;
        } else if (t.isAssignmentExpression(parent) && t.isIdentifier(parent.left)) {
          decodedVar = parent.left.name;
        }

        const functionParent = path.getFunctionParent();
        const scopeNode = functionParent?.node ?? file.ast.program;
        const decodeStart = path.node.start ?? -1;
        const events: ReachEvent[] = [];
        const authUses: Array<{ start: number; name: string }> = [];

        traverse(file.ast, {
          VariableDeclarator(inner) {
            if (!isInScope(inner, scopeNode) || !t.isIdentifier(inner.node.id)) return;
            const name = inner.node.id.name;
            const start = inner.node.start ?? Number.MAX_SAFE_INTEGER;
            if (!inner.node.init) return;

            if (t.isCallExpression(inner.node.init) && isJwtVerifyCall(inner.node.init)) {
              events.push({
                start,
                name,
                state: sameToken(file, decodeArg, inner.node.init.arguments[0] as t.Node | undefined)
                  ? "verified"
                  : "unknown",
              });
            } else if (t.isIdentifier(inner.node.init)) {
              events.push({ start, name, state: "decoded", sourceName: inner.node.init.name });
            } else {
              events.push({ start, name, state: "unknown" });
            }
          },

          AssignmentExpression(inner) {
            if (!isInScope(inner, scopeNode) || !t.isIdentifier(inner.node.left)) return;
            const name = inner.node.left.name;
            const start = inner.node.start ?? Number.MAX_SAFE_INTEGER;

            if (t.isCallExpression(inner.node.right) && isJwtVerifyCall(inner.node.right)) {
              events.push({
                start,
                name,
                state: sameToken(file, decodeArg, inner.node.right.arguments[0] as t.Node | undefined)
                  ? "verified"
                  : "unknown",
              });
            } else if (t.isIdentifier(inner.node.right)) {
              events.push({ start, name, state: "decoded", sourceName: inner.node.right.name });
            } else {
              events.push({ start, name, state: "unknown" });
            }

            if (t.isMemberExpression(inner.node.left) || t.isOptionalMemberExpression(inner.node.left)) {
              const root = getIdentifierRoot(inner.node.left);
              if (root) authUses.push({ start, name: root });
            }
          },

          UpdateExpression(inner) {
            if (!isInScope(inner, scopeNode) || !t.isIdentifier(inner.node.argument)) return;
            events.push({ start: inner.node.start ?? Number.MAX_SAFE_INTEGER, name: inner.node.argument.name, state: "unknown" });
          },

          MemberExpression(inner) {
            if (!isInScope(inner, scopeNode)) return;
            if (t.isCallExpression(inner.node.object) && isJwtDecodeCall(inner.node.object)) {
              const property = getMemberPropertyName(inner.node);
              if (property && AUTHZ_PROPERTY_PATTERN.test(property)) {
                authUses.push({ start: inner.node.start ?? Number.MAX_SAFE_INTEGER, name: "__inline_decode__" });
              }
              return;
            }
            const root = getIdentifierRoot(inner.node.object);
            const property = getMemberPropertyName(inner.node);
            if (root && property && AUTHZ_PROPERTY_PATTERN.test(property)) {
              authUses.push({ start: inner.node.start ?? Number.MAX_SAFE_INTEGER, name: root });
            }
          },

          CallExpression(inner) {
            if (!isInScope(inner, scopeNode) || isJwtVerifyCall(inner.node)) return;
            const calleeName = getCalleeName(inner.node.callee);
            if (!AUTHZ_CALL_PATTERN.test(calleeName)) return;
            for (const arg of inner.node.arguments) {
              if (t.isSpreadElement(arg)) continue;
              const root = getIdentifierRoot(arg);
              if (root) authUses.push({ start: inner.node.start ?? Number.MAX_SAFE_INTEGER, name: root });
            }
          },
        });

        if (!decodedVar) {
          const directMember = authUses.find(use => use.start >= decodeStart);
          if (!directMember) return;
        } else {
          authUses.sort((a, b) => a.start - b.start);
          events.sort((a, b) => a.start - b.start);

          const initialState = new Map<string, "decoded" | "verified" | "unknown">();
          initialState.set(decodedVar, "decoded");
          let unsafeUse: { start: number; name: string } | null = null;

          for (const use of authUses) {
            if (use.start < decodeStart) continue;
            const stateAtUse = new Map(initialState);

            for (const event of events) {
              if (event.start <= decodeStart || event.start >= use.start) continue;
              if (event.state === "decoded" && event.sourceName) {
                const sourceState = stateAtUse.get(event.sourceName) ?? "unknown";
                stateAtUse.set(event.name, sourceState);
              } else {
                stateAtUse.set(event.name, event.state);
              }
            }

            if (stateAtUse.get(use.name) === "decoded" || stateAtUse.get(use.name) === "unknown") {
              unsafeUse = use;
              break;
            }
          }

          if (!unsafeUse) return;

          const sameTokenVerifyBeforeUse = events.some(event =>
            event.start > decodeStart &&
            event.start < unsafeUse!.start &&
            event.state === "verified"
          );

          const key = `${file.path}:${line}:${decodedVar}`;
          if (seen.has(key)) return;
          seen.add(key);

          findings.push(addFinding(
            file,
            line,
            sameTokenVerifyBeforeUse ? "review" : "match",
            sameTokenVerifyBeforeUse ? "medium" : "high",
            [
              "jwt.decode() produces token claims without signature verification",
              `decoded value '${decodedVar}' participates in an authorization-sensitive use`,
              sameTokenVerifyBeforeUse
                ? "a same-token jwt.verify() exists, but the authorization value is not proven to originate from it"
                : "no proof that the value used for authorization was produced by jwt.verify()",
            ],
          ));
        }

        if (!decodedVar) {
          const key = `${file.path}:${line}:inline`;
          if (seen.has(key)) return;
          seen.add(key);
          findings.push(addFinding(
            file,
            line,
            "match",
            "high",
            [
              "jwt.decode() produces token claims without signature verification",
              "inline decoded value participates in an authorization-sensitive use",
              "no proof that the inline value used for authorization was produced by jwt.verify()",
            ],
          ));
        }
      },
    });

    return findings;
  },
};
