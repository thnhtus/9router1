/**
 * Unit tests for open-sse/translator/request/openai-to-commandcode.js
 *
 * Verified live against upstream `/alpha/generate` (curl, 2026-05-07):
 *  - params.system: STRING at top level (Anthropic-style; "system" role NOT in messages[])
 *  - params.messages[*].role ∈ {"user","assistant","tool"}
 *  - params.messages[*].content: Array<content_block> (NEVER string)
 *  - tools[*]: Anthropic plain {name, description, input_schema}
 */

import { describe, it, expect } from "vitest";
import { openaiToCommandCodeRequest } from "../../open-sse/translator/request/openai-to-commandcode.js";

const MODEL = "moonshotai/Kimi-K2.6";

describe("openaiToCommandCodeRequest — basic envelope", () => {
  it("returns the expected top-level envelope shape", () => {
    const out = openaiToCommandCodeRequest(MODEL, {
      messages: [{ role: "user", content: "hi" }],
    }, true);

    expect(out).toHaveProperty("threadId");
    expect(out).toHaveProperty("memory");
    expect(out).toHaveProperty("config");
    expect(out).toHaveProperty("params");
    expect(out.params.model).toBe(MODEL);
    expect(out.params.stream).toBe(true);
  });
});

describe("openaiToCommandCodeRequest — system handling", () => {
  it("hoists system messages to params.system (string), not messages[]", () => {
    const out = openaiToCommandCodeRequest(MODEL, {
      messages: [
        { role: "system", content: "You are concise." },
        { role: "user", content: "hi" },
      ],
    }, true);

    expect(typeof out.params.system).toBe("string");
    expect(out.params.system).toBe("You are concise.");
    const roles = out.params.messages.map((m) => m.role);
    expect(roles).not.toContain("system");
  });

  it("joins multiple system messages with blank line", () => {
    const out = openaiToCommandCodeRequest(MODEL, {
      messages: [
        { role: "system", content: "A" },
        { role: "system", content: "B" },
        { role: "user", content: "hi" },
      ],
    }, true);

    expect(out.params.system).toBe("A\n\nB");
  });

  it("omits params.system when no system messages", () => {
    const out = openaiToCommandCodeRequest(MODEL, {
      messages: [{ role: "user", content: "hi" }],
    }, true);
    expect(out.params.system).toBeUndefined();
  });
});

describe("openaiToCommandCodeRequest — content shape", () => {
  it("MUST always emit content as Array (never string) for user", () => {
    const out = openaiToCommandCodeRequest(MODEL, {
      messages: [{ role: "user", content: "hello" }],
    }, true);

    const u = out.params.messages[0];
    expect(Array.isArray(u.content)).toBe(true);
    expect(u.content[0]).toEqual({ type: "text", text: "hello" });
  });

  it("MUST always emit content as Array for assistant", () => {
    const out = openaiToCommandCodeRequest(MODEL, {
      messages: [
        { role: "user", content: "a" },
        { role: "assistant", content: "b" },
      ],
    }, true);
    const a = out.params.messages[1];
    expect(Array.isArray(a.content)).toBe(true);
    // Every assistant turn leads with a reasoning block (placeholder when the
    // client sent none) so reasoning-echo upstreams do not 400 mid-history.
    expect(a.content[0]).toEqual({ type: "reasoning", text: " " });
    expect(a.content[1]).toEqual({ type: "text", text: "b" });
  });
});

describe("openaiToCommandCodeRequest — tool role / tool-result (AI SDK)", () => {
  it("converts role:\"tool\" to role:\"tool\" with tool-result block; output is {type:\"text\",value}", () => {
    const out = openaiToCommandCodeRequest(MODEL, {
      messages: [
        { role: "user", content: "run X" },
        {
          role: "assistant",
          content: null,
          tool_calls: [
            { id: "call_1", type: "function", function: { name: "do_x", arguments: "{\"a\":1}" } },
          ],
        },
        { role: "tool", tool_call_id: "call_1", name: "do_x", content: "RESULT_OK" },
      ],
    }, true);

    const toolMsg = out.params.messages[out.params.messages.length - 1];
    expect(toolMsg.role).toBe("tool");
    const block = toolMsg.content[0];
    expect(block.type).toBe("tool-result");
    expect(block.toolCallId).toBe("call_1");
    expect(block.toolName).toBe("do_x");
    expect(block.output).toEqual({ type: "text", value: "RESULT_OK" });
  });
});

describe("openaiToCommandCodeRequest — assistant tool_calls / tool-call", () => {
  it("converts assistant.tool_calls[] into content blocks of type tool-call", () => {
    const out = openaiToCommandCodeRequest(MODEL, {
      messages: [
        { role: "user", content: "go" },
        {
          role: "assistant",
          content: null,
          tool_calls: [
            { id: "call_42", type: "function", function: { name: "search", arguments: "{\"q\":\"hi\"}" } },
          ],
        },
      ],
    }, true);

    const asst = out.params.messages[1];
    expect(asst.role).toBe("assistant");
    const tc = asst.content.find((b) => b.type === "tool-call");
    expect(tc).toBeDefined();
    expect(tc.toolCallId).toBe("call_42");
    expect(tc.toolName).toBe("search");
    expect(tc.input).toEqual({ q: "hi" });
  });
});

describe("openaiToCommandCodeRequest — assistant reasoning echo (multi-turn 400 fix)", () => {
  it("injects a placeholder reasoning block for a plain-text assistant turn missing reasoning_content", () => {
    // Regression: upstream 400 "Missing required parameter:
    // 'messages[N].reasoning_content' … send back the reasoning_content returned
    // with that message." An earlier assistant text turn with no echoed reasoning
    // must still carry a (placeholder) reasoning block.
    const out = openaiToCommandCodeRequest(MODEL, {
      messages: [
        { role: "user", content: "q1" },
        { role: "assistant", content: "a1" }, // no reasoning_content, no tool_calls
        { role: "user", content: "q2" },
      ],
    }, true);

    const asst = out.params.messages.find((m) => m.role === "assistant");
    expect(asst.content[0]).toEqual({ type: "reasoning", text: " " });
    expect(asst.content.some((b) => b.type === "text" && b.text === "a1")).toBe(true);
  });

  it("echoes the real reasoning_content when the client supplied it", () => {
    const out = openaiToCommandCodeRequest(MODEL, {
      messages: [
        { role: "user", content: "q" },
        { role: "assistant", content: "answer", reasoning_content: "the hidden thought" },
        { role: "user", content: "follow up" },
      ],
    }, true);

    const asst = out.params.messages.find((m) => m.role === "assistant");
    expect(asst.content[0]).toEqual({ type: "reasoning", text: "the hidden thought" });
  });

  it("guarantees a reasoning block on every assistant message in a long mixed history", () => {
    const out = openaiToCommandCodeRequest(MODEL, {
      messages: [
        { role: "user", content: "u1" },
        { role: "assistant", content: "text reply", reasoning_content: "r1" },
        { role: "user", content: "u2" },
        { role: "assistant", content: null, tool_calls: [{ id: "c1", type: "function", function: { name: "f", arguments: "{}" } }] },
        { role: "tool", tool_call_id: "c1", name: "f", content: "ok" },
        { role: "assistant", content: "final text without reasoning echo" },
        { role: "user", content: "continue" },
      ],
    }, true);

    const assistants = out.params.messages.filter((m) => m.role === "assistant");
    expect(assistants.length).toBe(3);
    for (const a of assistants) {
      expect(a.content[0].type).toBe("reasoning");
      expect(typeof a.content[0].text).toBe("string");
      expect(a.content[0].text.length).toBeGreaterThan(0);
    }
    // Real echoed reasoning is preserved.
    expect(assistants[0].content[0].text).toBe("r1");
    // Tool-call turn without echoed reasoning gets the placeholder.
    expect(assistants[1].content[0].text).toBe(" ");
    // Plain-text turn without echoed reasoning gets the placeholder (the gap).
    expect(assistants[2].content[0].text).toBe(" ");
  });
});

describe("openaiToCommandCodeRequest — tools schema conversion", () => {
  it("converts OpenAI {type:\"function\", function:{...}} to Anthropic plain {name, input_schema}", () => {
    const out = openaiToCommandCodeRequest(MODEL, {
      messages: [{ role: "user", content: "hi" }],
      tools: [
        {
          type: "function",
          function: {
            name: "weather",
            description: "Get weather",
            parameters: { type: "object", properties: { city: { type: "string" } }, required: ["city"] },
          },
        },
      ],
    }, true);

    const t = out.params.tools[0];
    expect(t.name).toBe("weather");
    expect(t.input_schema).toBeDefined();
    expect(t.input_schema.type).toBe("object");
    expect(t.function).toBeUndefined();
    expect(t.parameters).toBeUndefined();
  });

  it("preserves description on converted tool", () => {
    const out = openaiToCommandCodeRequest(MODEL, {
      messages: [{ role: "user", content: "hi" }],
      tools: [
        { type: "function", function: { name: "ping", description: "Ping the server", parameters: { type: "object" } } },
      ],
    }, true);
    expect(out.params.tools[0].description).toBe("Ping the server");
  });

  it("does not include tools field when input has none", () => {
    const out = openaiToCommandCodeRequest(MODEL, {
      messages: [{ role: "user", content: "hi" }],
    }, true);
    expect(out.params.tools).toBeUndefined();
  });
});

describe("openaiToCommandCodeRequest — native image blocks", () => {
  const PNG_B64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
  const DATA_URI = `data:image/png;base64,${PNG_B64}`;

  it("maps OpenAI image_url data URI to CommandCode {type:image,image,mimeType}", () => {
    const out = openaiToCommandCodeRequest(MODEL, {
      messages: [{
        role: "user",
        content: [
          { type: "text", text: "what color?" },
          { type: "image_url", image_url: { url: DATA_URI } },
        ],
      }],
    }, true);

    expect(out.params.messages[0].content).toEqual([
      { type: "text", text: "what color?" },
      { type: "image", image: DATA_URI, mimeType: "image/png", mediaType: "image/png" },
    ]);
  });

  it("maps Claude/OpenAI base64 image source to a data-URI image block", () => {
    const out = openaiToCommandCodeRequest(MODEL, {
      messages: [{
        role: "user",
        content: [
          { type: "image", source: { type: "base64", media_type: "image/png", data: PNG_B64 } },
        ],
      }],
    }, true);

    expect(out.params.messages[0].content).toEqual([
      { type: "image", image: DATA_URI, mimeType: "image/png", mediaType: "image/png" },
    ]);
  });

  it("does not stub dropped images as [image omitted]", () => {
    const out = openaiToCommandCodeRequest(MODEL, {
      messages: [{
        role: "user",
        content: [
          { type: "text", text: "see this" },
          { type: "image_url", image_url: { url: DATA_URI } },
        ],
      }],
    }, true);

    const texts = out.params.messages[0].content
      .filter((b) => b.type === "text")
      .map((b) => b.text);
    expect(texts).not.toContain("[image omitted]");
  });
});

describe("openaiToCommandCodeRequest — max_tokens ceiling", () => {
  // Upstream Zod-validates params.max_tokens <= 200000 (400 "Too big").
  it("clamps an oversized max_tokens to the upstream 200000 ceiling", () => {
    const out = openaiToCommandCodeRequest("recursive/flint-v1.1:free", {
      messages: [{ role: "user", content: "hi" }],
      max_tokens: 384000,
    }, true);
    expect(out.params.max_tokens).toBe(200000);
  });

  it("clamps max_output_tokens too, and keeps smaller budgets untouched", () => {
    const big = openaiToCommandCodeRequest(MODEL, {
      messages: [{ role: "user", content: "hi" }],
      max_output_tokens: 500000,
    }, true);
    expect(big.params.max_tokens).toBe(200000);

    const small = openaiToCommandCodeRequest(MODEL, {
      messages: [{ role: "user", content: "hi" }],
      max_tokens: 32000,
    }, true);
    expect(small.params.max_tokens).toBe(32000);
  });

  it("falls back to the default budget when max_tokens is missing or invalid", () => {
    const missing = openaiToCommandCodeRequest(MODEL, {
      messages: [{ role: "user", content: "hi" }],
    }, true);
    expect(missing.params.max_tokens).toBe(64000);

    const invalid = openaiToCommandCodeRequest(MODEL, {
      messages: [{ role: "user", content: "hi" }],
      max_tokens: -1,
    }, true);
    expect(invalid.params.max_tokens).toBe(64000);
  });
});
