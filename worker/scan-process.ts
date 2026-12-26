import { scanDirectory } from "../src/scanner/scanner";

const rootDir = process.argv[2];
const repoUrl = process.argv[3];
const blockSyncMs = Number(process.env.SHIPCHECK_TEST_BLOCK_SYNC_MS ?? "0");
const outputSize = Number(process.env.SHIPCHECK_TEST_OUTPUT_SIZE ?? "0");

async function main() {
  if (!rootDir || !repoUrl) throw new Error("Missing scan process arguments.");
  if (blockSyncMs > 0) {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, blockSyncMs);
  }
  if (outputSize > 0) {
    process.stdout.write("x".repeat(outputSize));
    return;
  }
  const report = await scanDirectory(rootDir, repoUrl);
  process.stdout.write(JSON.stringify(report));
}

void main().catch(error => {
  const message = error instanceof Error ? error.message : "Unexpected scan process error.";
  process.stderr.write(message);
  process.exitCode = 1;
});
