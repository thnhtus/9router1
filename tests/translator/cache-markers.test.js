// Cache-marker fixtures: one request per marker style through the shared policy.
// Locks what leaves the gateway for each capability shape, so a translator
// change that drops or duplicates markers fails here first.
import { describe, it, expect } from "vitest";
import { applyPromptCachePolicy } from "../../open-sse/translator/concerns/cacheAnchor.js";
import { FORMATS } from "../../open-sse/translator/formats.js";
import { countOpenAIMarkers } from "../../open-sse/translator/formats/openai.js";

const capability = (over = {}) => ({
  support: "unknown", mode: "passthrough", marker: "none",
  markerLimit: null, markerTargets: [], ttl: null, usage: null,
  ...over,
});

const policy = (capability, enabled = true) => ({ enabled, capability });

// OpenAI-shaped body: system prompt + a short exchange, the common coding-agent shape.
function openAIBody() {
  return {
    messages: [
      { role: "system", content: "You are a coding agent. Follow the repository rules." },
      { role: "user", content: "Read the config file." },
      { role: "assistant", content: "Here it is." },
      { role: "user", content: "Now change the port." },
    ],
  };
}

// Claude-shaped body with a tool, so the head anchors (system + tool) are in play.
function claudeBody() {
  return {
    system: [{ type: "text", text: "You are a coding agent." }],
    tools: [{ name: "read_file", description: "Read a file", input_schema: { type: "object", properties: {} } }],
    messages: [
      { role: "user", content: [{ type: "text", text: "Read the config file." }] },
      { role: "assistant", content: [{ type: "text", text: "Here it is." }] },
      { role: "user", content: [{ type: "text", text: "Now change the port." }] },
    ],
  };
}

const claudeMarkerCount = (body) => {
  let n = 0;
  for (const b of body.system || []) if (b.cache_control) n++;
  for (const t of body.tools || []) if (t.cache_control) n++;
  for (const m of body.messages || []) {
    if (Array.isArray(m.content)) for (const b of m.content) if (b.cache_control) n++;
  }
  return n;
};

describe("cache marker fixtures", () => {
  it("anthropic-ephemeral / Claude wire: head anchors, never more than 4", () => {
    const body = claudeBody();
    applyPromptCachePolicy(body, {
      provider: "anthropic", format: FORMATS.CLAUDE,
      policy: policy(capability({ support: "yes", mode: "auto", marker: "anthropic-ephemeral", markerLimit: 4 })),
    });
    expect(body.system[0].cache_control).toBeTruthy();
    expect(body.tools[0].cache_control).toBeTruthy();
    expect(claudeMarkerCount(body)).toBeLessThanOrEqual(4);
  });

  it("anthropic-ephemeral / OpenAI wire: anchors system + assistant tail", () => {
    const body = openAIBody();
    applyPromptCachePolicy(body, {
      provider: "openrouter", format: FORMATS.OPENAI,
      policy: policy(capability({ support: "yes", mode: "auto", marker: "anthropic-ephemeral", markerLimit: 4 })),
    });
    expect(countOpenAIMarkers(body)).toBeGreaterThan(0);
    expect(countOpenAIMarkers(body)).toBeLessThanOrEqual(4);
  });

  it("cache-key: adds prompt_cache_key once and keeps it stable", () => {
    const body = openAIBody();
    const ctx = {
      provider: "openai", format: FORMATS.OPENAI, sessionSeed: "session-abc",
      policy: policy(capability({ support: "yes", mode: "auto", marker: "cache-key" })),
    };
    applyPromptCachePolicy(body, ctx);
    expect(body.prompt_cache_key).toBe("session-abc");
    applyPromptCachePolicy(body, ctx);
    expect(body.prompt_cache_key).toBe("session-abc");
  });

  it("passthrough: client markers survive untouched", () => {
    const body = openAIBody();
    body.messages[0].content = [{ type: "text", text: "sys", cache_control: { type: "ephemeral" } }];
    applyPromptCachePolicy(body, {
      provider: "alicode", format: FORMATS.OPENAI,
      policy: policy(capability({ support: "yes", mode: "passthrough", marker: "anthropic-ephemeral", markerLimit: 4 })),
    });
    expect(body.messages[0].content[0].cache_control).toEqual({ type: "ephemeral" });
    expect(countOpenAIMarkers(body)).toBe(1);
  });

  it("no-support: every marker is stripped, client or gateway", () => {
    const body = openAIBody();
    body.messages[0].content = [{ type: "text", text: "sys", cache_control: { type: "ephemeral" } }];
    body.prompt_cache_key = "client";
    applyPromptCachePolicy(body, {
      provider: "kimchi", format: FORMATS.OPENAI,
      policy: policy(capability({ support: "no", mode: "none" })),
    });
    expect(countOpenAIMarkers(body)).toBe(0);
    expect(body.prompt_cache_key).toBeUndefined();
  });

  it("unknown: nothing is added and nothing is removed", () => {
    const body = openAIBody();
    const before = JSON.stringify(body);
    applyPromptCachePolicy(body, {
      provider: "commandcode", format: FORMATS.OPENAI, sessionSeed: "s",
      policy: policy(capability()),
    });
    expect(JSON.stringify(body)).toBe(before);
  });
});
