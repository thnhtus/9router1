import { describe, it, expect, beforeEach } from "vitest";
import {
  estimateRequestPromptTokens,
  registerPromptLimit,
  clearRuntimePromptLimits,
  getEffectivePromptLimit,
  parsePromptLimitFromError,
  learnPromptLimitFromError,
  applyContextLimitPrecheck,
} from "../../open-sse/services/contextLimitPrecheck.js";
import { expandCatalog } from "../../open-sse/services/copilotModels.js";
import { handleComboChat, purgeComboHealth } from "../../open-sse/services/combo.js";

function makeLargeBody(systemChars = 124000, toolCount = 63) {
  const tools = Array.from({ length: toolCount }, (_, i) => ({
    type: "function",
    function: {
      name: `tool_${i}`,
      description: "Tool description ".repeat(40),
      parameters: { type: "object", properties: { arg: { type: "string" } } },
    },
  }));
  return {
    messages: [
      { role: "system", content: "S".repeat(systemChars) },
      { role: "user", content: "tiếp tục" },
    ],
    tools,
  };
}

function makeSmallBody() {
  return {
    messages: [
      { role: "system", content: "You are a helpful assistant." },
      { role: "user", content: "Hello!" },
    ],
  };
}

function makeSseOk(text = "OK") {
  const chunk = `data: ${JSON.stringify({ choices: [{ delta: { content: text }, finish_reason: "stop" }] })}\n\ndata: [DONE]\n\n`;
  return new Response(chunk, {
    status: 200,
    headers: { "Content-Type": "text/event-stream" },
  });
}

describe("combo context limit pre-check", () => {
  beforeEach(() => {
    clearRuntimePromptLimits();
  });

  it("estimates prompt tokens across messages, system, and tools", () => {
    const small = estimateRequestPromptTokens(makeSmallBody());
    const large = estimateRequestPromptTokens(makeLargeBody());
    expect(small).toBeGreaterThan(5);
    expect(small).toBeLessThan(100);
    expect(large).toBeGreaterThan(35000);
  });

  it("uses provider-scoped overrides for github 12K models without affecting openai", () => {
    expect(getEffectivePromptLimit("github", "gpt-3.5-turbo-0613")).toBe(12288);
    expect(getEffectivePromptLimit("gh", "gpt-4o-mini")).toBe(12288);
    // OpenAI native gpt-4o-mini keeps its 128K window
    expect(getEffectivePromptLimit("openai", "gpt-4o-mini")).toBeGreaterThanOrEqual(128000);
  });

  it("registers Copilot catalog max_prompt_tokens on expandCatalog", () => {
    expandCatalog([
      {
        id: "custom-copilot-mini",
        name: "Custom Copilot Mini",
        capabilities: { type: "chat", limits: { max_prompt_tokens: 16384 } },
        policy: { state: "enabled" },
      },
    ]);
    expect(getEffectivePromptLimit("github", "custom-copilot-mini")).toBe(16384);
  });

  it("parses and learns prompt limits from 400 error strings", () => {
    const err = "prompt token count of 37997 exceeds the limit of 12288";
    expect(parsePromptLimitFromError(err)).toBe(12288);

    const learned = learnPromptLimitFromError("github", "gpt-4-o-preview", err);
    expect(learned).toBe(12288);
    expect(getEffectivePromptLimit("gh", "gpt-4-o-preview")).toBe(12288);
  });

  it("skips clearly oversized models and preserves them for small prompts", () => {
    const models = ["gh/gpt-3.5-turbo-0613", "gh/gpt-4o-mini", "oc/big-pickle"];

    const largeRes = applyContextLimitPrecheck(models, makeLargeBody());
    expect(largeRes.orderedModels).toEqual(["oc/big-pickle"]);
    expect(largeRes.skipped.map((s) => s.model)).toEqual([
      "gh/gpt-3.5-turbo-0613",
      "gh/gpt-4o-mini",
    ]);

    const smallRes = applyContextLimitPrecheck(models, makeSmallBody());
    expect(smallRes.orderedModels).toEqual(models);
    expect(smallRes.skipped).toEqual([]);
  });

  it("demotes borderline (tight) models behind roomier candidates", () => {
    registerPromptLimit("github", "tight-model", 12288, "catalog");
    // ~11,500 tokens: inside [12288 * 0.85 = 10444, 12288 * 1.25 = 15360]
    const borderlineBody = {
      messages: [{ role: "user", content: "A".repeat(46000) }],
    };
    const res = applyContextLimitPrecheck(
      ["gh/tight-model", "oc/big-pickle"],
      borderlineBody
    );
    expect(res.orderedModels).toEqual(["oc/big-pickle", "gh/tight-model"]);
    expect(res.demoted.map((d) => d.model)).toEqual(["gh/tight-model"]);
    expect(res.skipped).toEqual([]);
  });

  it("retains highest-limit candidates when every model in combo is oversized", () => {
    registerPromptLimit("github", "tiny-8k", 8192, "catalog");
    registerPromptLimit("github", "small-12k", 12288, "catalog");
    const res = applyContextLimitPrecheck(
      ["gh/tiny-8k", "gh/small-12k"],
      makeLargeBody()
    );
    expect(res.skipped).toEqual([]);
    expect(res.orderedModels).toEqual(["gh/small-12k", "gh/tiny-8k"]);
  });

  it("handleComboChat skips gh/gpt-3.5-turbo-0613 for 38K prompt and learns limit from 400 for uncatalogued models", async () => {
    await purgeComboHealth("worker-test");
    await purgeComboHealth("worker-test-learn");
    const tried = [];
    const log = { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} };

    // 1. Known 12K model is skipped before calling handleSingleModel
    const res1 = await handleComboChat({
      body: makeLargeBody(),
      models: ["gh/gpt-3.5-turbo-0613", "gh/gpt-4o-mini", "oc/big-pickle"],
      comboName: "worker-test",
      comboStrategy: "fallback",
      handleSingleModel: async (_body, modelStr) => {
        tried.push(modelStr);
        return makeSseOk("done");
      },
      log,
    });
    expect(res1.ok).toBe(true);
    expect(tried).toEqual(["oc/big-pickle"]);

    // 2. Uncatalogued model fails 400 once, learns 12288, and is skipped on the next request
    const tried2 = [];
    const comboModels = ["gh/uncatalogued-mini", "oc/big-pickle"];
    const res2 = await handleComboChat({
      body: makeLargeBody(),
      models: comboModels,
      comboName: "worker-test-learn",
      comboStrategy: "fallback",
      handleSingleModel: async (_body, modelStr) => {
        tried2.push(modelStr);
        if (modelStr === "gh/uncatalogued-mini") {
          return new Response(
            JSON.stringify({
              error: "prompt token count of 37997 exceeds the limit of 12288",
            }),
            { status: 400, headers: { "Content-Type": "application/json" } }
          );
        }
        return makeSseOk("ok");
      },
      log,
    });
    expect(res2.ok).toBe(true);
    expect(tried2).toEqual(["gh/uncatalogued-mini", "oc/big-pickle"]);
    expect(getEffectivePromptLimit("github", "uncatalogued-mini")).toBe(12288);

    const tried3 = [];
    const res3 = await handleComboChat({
      body: makeLargeBody(),
      models: comboModels,
      comboName: "worker-test-learn",
      comboStrategy: "fallback",
      handleSingleModel: async (_body, modelStr) => {
        tried3.push(modelStr);
        return makeSseOk("ok");
      },
      log,
    });
    expect(res3.ok).toBe(true);
    expect(tried3).toEqual(["oc/big-pickle"]);
  });
});
