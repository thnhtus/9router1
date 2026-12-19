import { describe, expect, it } from "vitest";
import {
  buildCachedJsonResponse,
  buildCachedStreamResponse,
} from "../../open-sse/services/responseCache.js";
import { FORMATS } from "../../open-sse/translator/formats.js";

// A stored global-scope cache entry: produced by deepseek and replayed to a
// request for a different commandcode model (the 2026-12-18 live regression).
function producerEntry(overrides = {}) {
  return {
    model: "deepseek/deepseek-v4-flash",
    provider: "commandcode",
    sourceFormat: FORMATS.OPENAI,
    status: 200,
    layer: "l1",
    createdAt: Date.now(),
    body: {
      id: "chatcmpl-producer-123",
      object: "chat.completion",
      created: 1797585751,
      model: "deepseek/deepseek-v4-flash",
      choices: [
        {
          index: 0,
          message: { role: "assistant", content: "BLUE-42, GREEN-7" },
          finish_reason: "stop",
        },
      ],
      usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
    },
    ...overrides,
  };
}

describe("cross-model global cache replay metadata", () => {
  it("rewrites producer model/id on a cross-model JSON hit without mutating the stored entry", async () => {
    const cached = producerEntry();
    const res = buildCachedJsonResponse(cached, "stealth/crux-alpha:free");

    expect(res.status).toBe(200);
    const json = await res.json();

    // Envelope normalized to the model the client actually requested.
    expect(json.model).toBe("stealth/crux-alpha:free");
    expect(json.id).toMatch(/^chatcmpl-cache-/);
    expect(json.id).not.toBe("chatcmpl-producer-123");

    // Cached content/usage are preserved.
    expect(json.choices[0].message.content).toBe("BLUE-42, GREEN-7");
    expect(json.usage.total_tokens).toBe(15);

    // The shared stored entry is never mutated (producer identity retained).
    expect(cached.body.model).toBe("deepseek/deepseek-v4-flash");
    expect(cached.body.id).toBe("chatcmpl-producer-123");

    // Transport-layer provenance headers intentionally keep the true producer.
    expect(res.headers.get("x-9router-cache")).toBe("hit");
    expect(res.headers.get("x-9router-cache-model")).toBe("deepseek/deepseek-v4-flash");
    expect(res.headers.get("x-9router-cache-provider")).toBe("commandcode");
  });

  it("leaves the JSON body byte-identical for same-model hits", async () => {
    const cached = producerEntry();
    const res = buildCachedJsonResponse(cached, "deepseek/deepseek-v4-flash");
    const json = await res.json();
    expect(json.model).toBe("deepseek/deepseek-v4-flash");
    expect(json.id).toBe("chatcmpl-producer-123");
  });

  it("is a no-op when requestedModel is omitted (backward compatible)", async () => {
    const cached = producerEntry();
    const res = buildCachedJsonResponse(cached);
    const json = await res.json();
    expect(json.model).toBe("deepseek/deepseek-v4-flash");
    expect(json.id).toBe("chatcmpl-producer-123");
  });

  it("does not rewrite when producer identity is unknown", async () => {
    const cached = producerEntry();
    cached.model = "";
    delete cached.body.model; // no producer model anywhere
    const res = buildCachedJsonResponse(cached, "stealth/crux-alpha:free");
    const json = await res.json();
    expect(json.id).toBe("chatcmpl-producer-123");
  });

  it("rewrites model/id in replayed OpenAI SSE frames on a cross-model stream hit", async () => {
    const cached = producerEntry();
    const res = buildCachedStreamResponse(cached, FORMATS.OPENAI, "stealth/crux-alpha:free");

    expect(res.status).toBe(200);
    const text = await res.text();

    expect(text).toContain("stealth/crux-alpha:free");
    expect(text).not.toContain("deepseek/deepseek-v4-flash");
    expect(text).not.toContain("chatcmpl-producer-123");
    expect(text).toMatch(/chatcmpl-cache-/);
    expect(text).toContain("BLUE-42, GREEN-7");
  });

  it("preserves producer id/model in stream replay for same-model hits", async () => {
    const cached = producerEntry();
    const res = buildCachedStreamResponse(cached, FORMATS.OPENAI, "deepseek/deepseek-v4-flash");
    const text = await res.text();
    expect(text).toContain("deepseek/deepseek-v4-flash");
    expect(text).toContain("chatcmpl-producer-123");
  });

  it("is a no-op for stream replay when requestedModel is omitted", async () => {
    const cached = producerEntry();
    const res = buildCachedStreamResponse(cached, FORMATS.OPENAI);
    const text = await res.text();
    expect(text).toContain("deepseek/deepseek-v4-flash");
    expect(text).toContain("chatcmpl-producer-123");
  });
});
