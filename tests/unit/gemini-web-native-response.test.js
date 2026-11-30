import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/usageDb.js", () => ({
  appendRequestLog: vi.fn(async () => {}),
  saveRequestDetail: vi.fn(async () => {}),
  saveRequestUsage: vi.fn(async () => {}),
}));

const { FORMATS } = await import("../../open-sse/translator/formats.js");
const { translateNonStreamingResponse } = await import("../../open-sse/handlers/chatCore/nonStreamingHandler.js");
const { translateResponse, initState } = await import("../../open-sse/translator/index.js");

const GEMINI_NATIVE_COMPLETION = {
  candidates: [
    {
      content: { role: "model", parts: [{ text: "Xin chào từ gemini-web" }] },
      finishReason: "STOP",
    },
  ],
  modelVersion: "gemini-web-auto",
};

describe("gemini-web native Gemini response translation", () => {
  it("passes native Gemini completion through to Gemini clients", () => {
    const out = translateNonStreamingResponse(GEMINI_NATIVE_COMPLETION, FORMATS.GEMINI, FORMATS.GEMINI);
    expect(out).toEqual(GEMINI_NATIVE_COMPLETION);
  });

  it("translates native Gemini completion to OpenAI chat.completion", () => {
    const out = translateNonStreamingResponse(GEMINI_NATIVE_COMPLETION, FORMATS.GEMINI, FORMATS.OPENAI);
    expect(out.object).toBe("chat.completion");
    expect(out.choices[0].message).toEqual({ role: "assistant", content: "Xin chào từ gemini-web" });
    expect(out.choices[0].finish_reason).toBe("stop");
  });

  it("translates native Gemini completion to Claude message (second hop)", () => {
    const out = translateNonStreamingResponse(GEMINI_NATIVE_COMPLETION, FORMATS.GEMINI, FORMATS.CLAUDE);
    expect(out.type).toBe("message");
    expect(out.role).toBe("assistant");
    expect(out.content).toEqual([{ type: "text", text: "Xin chào từ gemini-web" }]);
    expect(out.stop_reason).toBe("end_turn");
  });

  it("translates native Gemini completion to OpenAI Responses output (second hop)", () => {
    const out = translateNonStreamingResponse(GEMINI_NATIVE_COMPLETION, FORMATS.GEMINI, FORMATS.OPENAI_RESPONSES);
    expect(out.object).toBe("response");
    const message = out.output.find((item) => item.type === "message");
    expect(message.content).toEqual([{ type: "output_text", text: "Xin chào từ gemini-web", annotations: [] }]);
  });

  it("translates native Gemini SSE chunks through translateResponse to OpenAI and Claude", () => {
    const chunks = [
      { candidates: [{ content: { role: "model", parts: [{ text: "Hi " }] } }], modelVersion: "gemini-web-auto" },
      { candidates: [{ content: { role: "model", parts: [{ text: "there" }] }, finishReason: "STOP" }], modelVersion: "gemini-web-auto" },
    ];

    const openaiState = initState(FORMATS.GEMINI);
    const openaiOut = chunks.flatMap((c) => translateResponse(FORMATS.GEMINI, FORMATS.OPENAI, c, openaiState));
    const openaiText = openaiOut.map((c) => c.choices?.[0]?.delta?.content || "").join("");
    expect(openaiText).toBe("Hi there");
    expect(openaiOut.at(-1).choices[0].finish_reason).toBe("stop");

    const claudeState = initState(FORMATS.GEMINI);
    const claudeOut = chunks.flatMap((c) => translateResponse(FORMATS.GEMINI, FORMATS.CLAUDE, c, claudeState));
    const claudeText = claudeOut
      .filter((e) => e.type === "content_block_delta")
      .map((e) => e.delta?.text || "")
      .join("");
    expect(claudeText).toBe("Hi there");
    expect(claudeOut.some((e) => e.type === "message_stop")).toBe(true);
  });
});
