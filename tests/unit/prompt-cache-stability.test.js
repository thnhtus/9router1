import { describe, it, expect, beforeEach } from "vitest";
import { injectSystemPrompt } from "../../open-sse/rtk/systemInject.js";
import { anchorClaudeCache } from "../../open-sse/translator/formats/claude.js";
import { anchorOpenRouterCache, isOpenRouterCacheModel } from "../../open-sse/translator/formats/openai.js";
import { applyContextBudget, clearContextBudgetEpochs } from "../../open-sse/services/contextBudget.js";
import { toOpenAIUsage } from "../../open-sse/translator/concerns/usage.js";
import { resolveSessionCaveman, clearCavemanSessionLocks } from "../../open-sse/handlers/chatCore.js";
import { FORMATS } from "../../open-sse/translator/formats.js";

describe("Gói A: Prompt Cache Stability & Provider Extensions", () => {
  beforeEach(() => {
    clearContextBudgetEpochs();
    clearCavemanSessionLocks();
  });

  it("places dynamic system injections AFTER static cache_control breakpoint and keeps prefix byte-identical", () => {
    const baseSystem = [
      { type: "text", text: "Core system rules." },
      { type: "text", text: "Static tool instructions.", cache_control: { type: "ephemeral", ttl: "1h" } },
    ];
    const body = {
      model: "claude-sonnet-4-6",
      system: structuredClone(baseSystem),
      messages: [
        { role: "user", content: [{ type: "text", text: "hi" }] },
        { role: "assistant", content: [{ type: "text", text: "hello" }] },
        { role: "user", content: [{ type: "text", text: "next" }] },
      ],
    };

    injectSystemPrompt(body, FORMATS.CLAUDE, "Dynamic caveman instruction");
    anchorClaudeCache(body);

    // Dynamic block sits at the tail, after the 1h static anchor
    expect(body.system).toHaveLength(3);
    expect(body.system[1].text).toBe("Static tool instructions.");
    expect(body.system[1].cache_control).toEqual({ type: "ephemeral", ttl: "1h" });
    expect(body.system[2].text).toBe("Dynamic caveman instruction");
    expect(body.system[2].cache_control).toBeUndefined();

    // Prefix up to the 1h breakpoint is byte-identical to original static system
    expect(JSON.stringify(body.system.slice(0, 2))).toBe(JSON.stringify(baseSystem));
  });

  it("locks Caveman active/inactive decision per session to prevent mid-session cache busting", () => {
    expect(resolveSessionCaveman("sess-1", { enabled: true, level: "full", lossySaverAllowed: true })).toBe(true);
    // Turn 2 has lossySaverAllowed=false, but session remains locked to true
    expect(resolveSessionCaveman("sess-1", { enabled: true, level: "full", lossySaverAllowed: false })).toBe(true);

    expect(resolveSessionCaveman("sess-2", { enabled: true, level: "full", lossySaverAllowed: false })).toBe(false);
    expect(resolveSessionCaveman("sess-2", { enabled: true, level: "full", lossySaverAllowed: true })).toBe(false);
  });

  it("keeps Context Budget folded prefix byte-identical across turns within the same epoch", () => {
    const big = (ch, n) => ch.repeat(n);
    const turn1 = {
      messages: [
        { role: "user", content: "start" },
        { role: "tool", tool_call_id: "t1", content: big("a", 2000) },
        { role: "tool", tool_call_id: "t2", content: big("b", 2000) },
        { role: "tool", tool_call_id: "t3", content: big("c", 200) },
      ],
    };
    const r1 = applyContextBudget(turn1, {
      sessionId: "epoch-sess",
      budgetTokens: 600,
      keepToolResults: 1,
      foldCapChars: 50,
    });
    expect(r1.applied).toBe(true);
    const snapshotPrefix = JSON.stringify(turn1.messages.slice(0, 3));

    // Turn 2 adds a small tool result; total still under budget after re-applying watermark
    const turn2 = {
      messages: [
        { role: "user", content: "start" },
        { role: "tool", tool_call_id: "t1", content: big("a", 2000) },
        { role: "tool", tool_call_id: "t2", content: big("b", 2000) },
        { role: "tool", tool_call_id: "t3", content: big("c", 200) },
        { role: "tool", tool_call_id: "t4", content: big("d", 100) },
      ],
    };
    applyContextBudget(turn2, {
      sessionId: "epoch-sess",
      budgetTokens: 600,
      keepToolResults: 1,
      foldCapChars: 50,
    });
    // The folded prefix [0..2] must be 100% byte-identical (t3 was NOT newly folded!)
    expect(JSON.stringify(turn2.messages.slice(0, 3))).toBe(snapshotPrefix);
    expect(turn2.messages[3].content).toBe(big("c", 200));
  });

  it("anchors cache_control for OpenRouter Claude/Gemini models without exceeding 4 markers", () => {
    expect(isOpenRouterCacheModel("anthropic/claude-sonnet-4.5")).toBe(true);
    expect(isOpenRouterCacheModel("google/gemini-2.5-pro")).toBe(true);
    expect(isOpenRouterCacheModel("openai/gpt-4o")).toBe(false);

    const body = {
      model: "anthropic/claude-sonnet-4.5",
      messages: [
        { role: "system", content: "System instructions" },
        { role: "user", content: "Hello" },
        { role: "assistant", content: "World" },
        { role: "user", content: "Follow up" },
      ],
    };
    anchorOpenRouterCache(body);
    expect(Array.isArray(body.messages[0].content)).toBe(true);
    expect(body.messages[0].content[0].cache_control).toEqual({ type: "ephemeral" });
    expect(Array.isArray(body.messages[2].content)).toBe(true);
    expect(body.messages[2].content[0].cache_control).toEqual({ type: "ephemeral" });
  });

  it("reads AI SDK cachedInputTokens and DeepSeek prompt_cache_hit_tokens for commandcode", () => {
    const aiSdk = toOpenAIUsage({
      inputTokens: 40000, outputTokens: 200, totalTokens: 40200, cachedInputTokens: 30000,
    }, "commandcode");
    expect(aiSdk.prompt_tokens_details.cached_tokens).toBe(30000);

    const deepseek = toOpenAIUsage({
      inputTokens: 81800, outputTokens: 511, totalTokens: 82311, prompt_cache_hit_tokens: 60000,
    }, "commandcode");
    expect(deepseek.prompt_tokens_details.cached_tokens).toBe(60000);
  });

  it("extracts cachedTokens and cacheCreationTokens for commandcode", () => {
    const u = toOpenAIUsage({
      inputTokens: 1200,
      outputTokens: 150,
      cachedTokens: 800,
      cacheCreationTokens: 100,
    }, "commandcode");
    expect(u).toEqual({
      prompt_tokens: 1200,
      completion_tokens: 150,
      total_tokens: 1350,
      prompt_tokens_details: {
        cached_tokens: 800,
        cache_creation_tokens: 100,
      },
    });
  });
});
