import { beforeEach, describe, expect, it, vi } from "vitest";

describe("provider-agnostic AI client", () => {
  beforeEach(() => {
    vi.resetModules();
    process.env.AI_PROVIDER = "openai";
    process.env.OPENAI_API_KEY = "disposable-test-key";
  });

  it("rejects oversized OpenAI response bodies", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(
      JSON.stringify({ choices: [{ message: { content: "x".repeat(128 * 1024 + 1) } }] }),
      { status: 200, headers: { "content-type": "application/json" } },
    )));
    const { getLLMProvider } = await import("@/ai/client");
    await expect(getLLMProvider().complete({
      system: "test",
      messages: [{ role: "user", content: "test" }],
    })).rejects.toThrow(/output limit/i);
  });
});
