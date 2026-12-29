// Spec 044 / US2: post-commit terminal error frame builder. The abort/stall path is wired
// through pipeWithDisconnect(onAbortTerminal); buildStreamErrorBytes is the shared encoder.
// Handler-level stream/transform wiring is verified by lint + live fault-injection, not
// brittle SSE/Response mocks.
import { describe, expect, it } from "vitest";
import { buildStreamErrorBytes } from "../../open-sse/utils/streamHelpers.js";
import { FORMATS } from "../../open-sse/translator/formats.js";

const decode = (bytes) => new TextDecoder().decode(bytes);

describe("US2 terminal error frame (044)", () => {
  it("builds an OpenAI SSE error frame carrying the real message and [DONE]", () => {
    const out = decode(
      buildStreamErrorBytes(504, "upstream ended abnormally (other)", FORMATS.OPENAI),
    );
    expect(out).toContain("upstream ended abnormally");
    expect(out).toContain("error");
    expect(out).toContain("data:");
    expect(out).toContain("[DONE]");
  });

  it("builds a Claude error event for the claude client format", () => {
    const out = decode(
      buildStreamErrorBytes(502, "upstream capacity exhausted", FORMATS.CLAUDE),
    );
    expect(out).toContain("upstream capacity exhausted");
    expect(out).toMatch(/error/i);
  });

  it("never fabricates a successful finish_reason in the error body", () => {
    const out = decode(buildStreamErrorBytes(502, "boom", FORMATS.OPENAI));
    expect(out).not.toContain('"finish_reason":"stop"');
    expect(out).not.toContain('"finish_reason": "stop"');
  });
});
