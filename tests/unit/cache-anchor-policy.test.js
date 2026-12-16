// applyPromptCachePolicy: one dispatch for every provider, driven by capability.
import { describe, it, expect } from "vitest";
import { applyPromptCachePolicy } from "../../open-sse/translator/concerns/cacheAnchor.js";
import { FORMATS } from "../../open-sse/translator/formats.js";
import { countOpenAIMarkers } from "../../open-sse/translator/formats/openai.js";
import { resolvePromptCachePolicy } from "../../open-sse/config/responseCacheConfig.js";
import { setResponseCacheOverride, clearResponseCacheOverride } from "../../open-sse/config/responseCacheConfig.js";

const cap = (over = {}) => ({
  support: "unknown", mode: "passthrough", marker: "none",
  markerLimit: null, markerTargets: [], ttl: null, usage: null,
  ...over,
});

const policy = (capability, enabled = true) => ({ enabled, capability });

const openaiBody = () => ({
  messages: [
    { role: "system", content: "long system prompt" },
    { role: "user", content: "hello" },
    { role: "assistant", content: "hi" },
    { role: "user", content: "follow up" },
  ],
});

const claudeBody = () => ({
  system: [{ type: "text", text: "system" }],
  tools: [{ name: "t", input_schema: { type: "object" } }],
  messages: [
    { role: "user", content: [{ type: "text", text: "hello" }] },
    { role: "assistant", content: [{ type: "text", text: "hi" }] },
    { role: "user", content: [{ type: "text", text: "again" }] },
  ],
});

describe("applyPromptCachePolicy", () => {
  it("strips markers when the provider does not support caching", () => {
    const body = openaiBody();
    body.messages[0].content = [{ type: "text", text: "sys", cache_control: { type: "ephemeral" } }];
    body.prompt_cache_key = "client-key";
    applyPromptCachePolicy(body, { provider: "x", format: FORMATS.OPENAI, policy: policy(cap({ support: "no" })) });
    expect(countOpenAIMarkers(body)).toBe(0);
    expect(body.prompt_cache_key).toBeUndefined();
  });

  it("strips Claude markers too when unsupported", () => {
    const body = claudeBody();
    body.system[0].cache_control = { type: "ephemeral" };
    body.tools[0].cache_control = { type: "ephemeral" };
    body.messages[2].content[0].cache_control = { type: "ephemeral" };
    applyPromptCachePolicy(body, { provider: "x", format: FORMATS.CLAUDE, policy: policy(cap({ support: "no" })) });
    expect(body.system[0].cache_control).toBeUndefined();
    expect(body.tools[0].cache_control).toBeUndefined();
    expect(body.messages[2].content[0].cache_control).toBeUndefined();
  });

  it("passes client markers through and adds none when capability is unknown", () => {
    const body = openaiBody();
    body.messages[0].content = [{ type: "text", text: "sys", cache_control: { type: "ephemeral" } }];
    applyPromptCachePolicy(body, { provider: "x", format: FORMATS.OPENAI, policy: policy(cap()) });
    expect(countOpenAIMarkers(body)).toBe(1);
    applyPromptCachePolicy(body, { provider: "x", format: FORMATS.OPENAI, sessionSeed: "s1", policy: policy(cap()) });
    expect(body.prompt_cache_key).toBeUndefined();
  });

  it("keeps client markers on passthrough providers and adds none", () => {
    const body = openaiBody();
    body.messages[0].content = [{ type: "text", text: "sys", cache_control: { type: "ephemeral" } }];
    applyPromptCachePolicy(body, {
      provider: "alicode", format: FORMATS.OPENAI,
      policy: policy(cap({ support: "yes", mode: "passthrough", marker: "anthropic-ephemeral", markerLimit: 4 })),
    });
    expect(countOpenAIMarkers(body)).toBe(1);
  });

  it("anchors anthropic-ephemeral markers up to the limit on a Claude body", () => {
    const body = claudeBody();
    applyPromptCachePolicy(body, {
      provider: "anthropic", format: FORMATS.CLAUDE,
      policy: policy(cap({ support: "yes", mode: "auto", marker: "anthropic-ephemeral", markerLimit: 4 })),
    });
    expect(body.system[0].cache_control).toBeTruthy();
    expect(body.tools[0].cache_control).toBeTruthy();
  });

  it("adds nothing when the client already spent the marker budget", () => {
    const body = openaiBody();
    for (const m of body.messages) {
      if (typeof m.content === "string") m.content = [{ type: "text", text: m.content, cache_control: { type: "ephemeral" } }];
    }
    applyPromptCachePolicy(body, {
      provider: "openrouter", format: FORMATS.OPENAI,
      policy: policy(cap({ support: "yes", mode: "auto", marker: "anthropic-ephemeral", markerLimit: 4 })),
    });
    expect(countOpenAIMarkers(body)).toBe(4);
  });

  it("sets prompt_cache_key from the session seed for cache-key providers", () => {
    const body = openaiBody();
    applyPromptCachePolicy(body, {
      provider: "openai", format: FORMATS.OPENAI, sessionSeed: "sess-1",
      policy: policy(cap({ support: "yes", mode: "auto", marker: "cache-key" })),
    });
    expect(body.prompt_cache_key).toBe("sess-1");
  });

  it("leaves an existing prompt_cache_key alone", () => {
    const body = { ...openaiBody(), prompt_cache_key: "client" };
    applyPromptCachePolicy(body, {
      provider: "openai", format: FORMATS.OPENAI, sessionSeed: "sess-1",
      policy: policy(cap({ support: "yes", mode: "auto", marker: "cache-key" })),
    });
    expect(body.prompt_cache_key).toBe("client");
  });

  it("does not anchor when the policy is disabled, but still strips for unsupported providers", () => {
    const auto = claudeBody();
    applyPromptCachePolicy(auto, {
      provider: "anthropic", format: FORMATS.CLAUDE,
      policy: policy(cap({ support: "yes", mode: "auto", marker: "anthropic-ephemeral", markerLimit: 4 }), false),
    });
    expect(auto.system[0].cache_control).toBeUndefined();

    const unsupported = claudeBody();
    unsupported.system[0].cache_control = { type: "ephemeral" };
    applyPromptCachePolicy(unsupported, {
      provider: "x", format: FORMATS.CLAUDE,
      policy: policy(cap({ support: "no" }), false),
    });
    expect(unsupported.system[0].cache_control).toBeUndefined();
  });

  it("fails open on a malformed body", () => {
    expect(() => applyPromptCachePolicy(null, {})).not.toThrow();
    expect(applyPromptCachePolicy(undefined, {})).toBeUndefined();
  });
});

describe("resolvePromptCachePolicy precedence", () => {
  it("per-provider override beats the global toggle, which beats the default", () => {
    try {
      setResponseCacheOverride({ enabled: false, autoPromptCache: false, promptCacheProviderOverrides: { anthropic: true } });
      expect(resolvePromptCachePolicy({ provider: "anthropic" }).enabled).toBe(true);
      expect(resolvePromptCachePolicy({ provider: "anthropic" }).source).toBe("provider-override");

      expect(resolvePromptCachePolicy({ provider: "openai" }).enabled).toBe(false);
      expect(resolvePromptCachePolicy({ provider: "openai" }).source).toBe("global");

      setResponseCacheOverride({ promptCacheProviderOverrides: {} });
      expect(resolvePromptCachePolicy({ provider: "openai" }).enabled).toBe(false);

      setResponseCacheOverride({ autoPromptCache: true });
      expect(resolvePromptCachePolicy({ provider: "openai" }).enabled).toBe(true);
    } finally {
      clearResponseCacheOverride();
    }
  });

  it("resolves an override given under a provider alias", () => {
    try {
      setResponseCacheOverride({ promptCacheProviderOverrides: { cmc: true }, autoPromptCache: false });
      expect(resolvePromptCachePolicy({ provider: "commandcode" }).enabled).toBe(true);
    } finally {
      clearResponseCacheOverride();
    }
  });
});
