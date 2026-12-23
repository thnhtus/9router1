/**
 * Unit tests for length-stop output-cap learning (finish_reason=length).
 *
 * Spec 041 learned maxTokensCap only from HTTP 400 errors. Free/routed upstreams
 * truncate with HTTP 200 + finish_reason "length" at a real ceiling far below the
 * advertised catalog maxOutput. These tests cover the pure decision, fail-open
 * registration, the request-detail observer, /v1/models publishing getter, and
 * the normalize clamp integration.
 */
import { describe, test, expect, beforeEach } from "vitest";
import {
  computeLengthCap,
  learnCapFromLengthStop,
  observeLengthCapFromRequestDetail,
  getLearnedMaxTokensCap,
  getShapeConstraint,
  registerShapeConstraint,
  normalizeRequestForModel,
  clearShapeConstraints,
} from "../../open-sse/services/requestShape.js";

const CMX = "cmc/stealth/crux-alpha:free";
const FIELDS = {
  finishReason: "length",
  outputTokens: 12000,
  promptTokens: 7000,
  requestedMaxTokens: 200000,
  contextWindow: 1048576,
};

beforeEach(() => {
  clearShapeConstraints();
});

describe("computeLengthCap (pure decision)", () => {
  test("learns a provider cap from a clean length stop far below the request", () => {
    expect(computeLengthCap(FIELDS)).toBe(12000);
  });

  test("rejects non-length finish reasons", () => {
    expect(computeLengthCap({ ...FIELDS, finishReason: "stop" })).toBeNull();
    expect(computeLengthCap({ ...FIELDS, finishReason: "tool_calls" })).toBeNull();
    expect(computeLengthCap({ ...FIELDS, finishReason: null })).toBeNull();
  });

  test("rejects empty / tiny output (context-fill or aborted, not an output cap)", () => {
    expect(computeLengthCap({ ...FIELDS, outputTokens: 0 })).toBeNull();
    expect(computeLengthCap({ ...FIELDS, outputTokens: 512 })).toBeNull();
  });

  test("rejects when output is within margin of the requested cap (our own clamp)", () => {
    // Requested 16000, model produced 16000 and stopped length: hit the limit we
    // already sent, no new provider ceiling to learn. Also keeps re-learning
    // idempotent after normalize clamps max_tokens to a learned value.
    expect(computeLengthCap({
      ...FIELDS,
      requestedMaxTokens: 16000,
      outputTokens: 16000,
      promptTokens: 1000,
      contextWindow: 128000,
    })).toBeNull();
  });

  test("rejects context-window pressure truncation (input fills the window)", () => {
    // MiMo-style silent overflow: large prompt leaves no output room.
    expect(computeLengthCap({
      ...FIELDS,
      contextWindow: 128000,
      promptTokens: 125000,
      outputTokens: 3000,
    })).toBeNull();
  });

  test("rejects when the requested ceiling is missing/invalid", () => {
    expect(computeLengthCap({ ...FIELDS, requestedMaxTokens: undefined })).toBeNull();
    expect(computeLengthCap({ ...FIELDS, requestedMaxTokens: 0 })).toBeNull();
  });

  test("never throws on malformed input", () => {
    expect(computeLengthCap(undefined)).toBeNull();
    expect(computeLengthCap(null)).toBeNull();
    expect(computeLengthCap({})).toBeNull();
    expect(computeLengthCap({ outputTokens: "not-a-number" })).toBeNull();
  });
});

describe("learnCapFromLengthStop + publishing getter", () => {
  test("registers a length-learned cap and exposes it via getLearnedMaxTokensCap", () => {
    const cap = learnCapFromLengthStop(CMX, FIELDS);
    expect(cap).toBe(12000);

    const stored = getShapeConstraint("cmc", "stealth/crux-alpha:free");
    expect(stored.maxTokensCap).toBe(12000);
    expect(stored.source).toBe("length-learned");
    expect(stored.learnedAt).toBeTruthy();

    expect(getLearnedMaxTokensCap("cmc", "stealth/crux-alpha:free")).toBe(12000);
  });

  test("supports the (provider/model, fields) shorthand", () => {
    const cap = learnCapFromLengthStop(CMX, { ...FIELDS, outputTokens: 9000 });
    expect(cap).toBe(9000);
    expect(getLearnedMaxTokensCap("cmc", "stealth/crux-alpha:free")).toBe(9000);
  });

  test("only tightens: never raises an existing tighter/authoritative cap", () => {
    registerShapeConstraint("cmc", "stealth/crux-alpha:free", {
      maxTokensCap: 8000,
      source: "learned",
    });
    // A later length stop at 16000 must not raise the known 8000 ceiling.
    const result = learnCapFromLengthStop(CMX, { ...FIELDS, outputTokens: 16000 });
    expect(result).toBeNull();
    expect(getShapeConstraint("cmc", "stealth/crux-alpha:free").maxTokensCap).toBe(8000);
    expect(getLearnedMaxTokensCap("cmc", "stealth/crux-alpha:free")).toBe(8000);
  });

  test("getLearnedMaxTokensCap is null for catalog-only limits", () => {
    // No registration: derived catalog maxOutput (200k fallback) must NOT be
    // published as a learned cap.
    expect(getLearnedMaxTokensCap("cmc", "stealth/crux-alpha:free")).toBeNull();
  });

  test("fail-open on unknown model / bad args", () => {
    expect(learnCapFromLengthStop(null, null, null)).toBeNull();
    expect(learnCapFromLengthStop(CMX, { finishReason: "stop" })).toBeNull();
  });
});

describe("observeLengthCapFromRequestDetail (persisted detail funnel)", () => {
  test("learns from an OpenAI-shaped streaming length detail", () => {
    const detail = {
      provider: "commandcode",
      model: "stealth/crux-alpha:free",
      request: { model: CMX, max_tokens: 200000, messages: [] },
      response: {
        type: "streaming",
        finish_reason: "length",
        usage: { prompt_tokens: 7000, completion_tokens: 12000 },
      },
      tokens: { prompt_tokens: 7000, completion_tokens: 12000 },
    };
    expect(observeLengthCapFromRequestDetail(detail)).toBe(12000);
    expect(getLearnedMaxTokensCap("cmc", "stealth/crux-alpha:free")).toBe(12000);
  });

  test("learns from a Claude-shaped max_tokens stop_reason detail", () => {
    const detail = {
      provider: "commandcode",
      model: "stealth/crux-alpha:free",
      request: { model: CMX, max_completion_tokens: 200000 },
      response: {
        stop_reason: "max_tokens",
        usage: { input_tokens: 7000, output_tokens: 9000 },
      },
    };
    expect(observeLengthCapFromRequestDetail(detail)).toBe(9000);
    expect(getLearnedMaxTokensCap("cmc", "stealth/crux-alpha:free")).toBe(9000);
  });

  test("ignores a normal stop and does not register", () => {
    const detail = {
      provider: "commandcode",
      model: "stealth/crux-alpha:free",
      request: { model: CMX, max_tokens: 200000 },
      response: { finish_reason: "stop", usage: { prompt_tokens: 7000, completion_tokens: 4000 } },
      tokens: { prompt_tokens: 7000, completion_tokens: 4000 },
    };
    expect(observeLengthCapFromRequestDetail(detail)).toBeNull();
    expect(getLearnedMaxTokensCap("cmc", "stealth/crux-alpha:free")).toBeNull();
  });

  test("never throws on null / empty / malformed detail", () => {
    expect(observeLengthCapFromRequestDetail(null)).toBeNull();
    expect(observeLengthCapFromRequestDetail(undefined)).toBeNull();
    expect(observeLengthCapFromRequestDetail({})).toBeNull();
    expect(observeLengthCapFromRequestDetail({ response: "not-an-object" })).toBeNull();
  });
});

describe("normalizeRequestForModel clamps to the learned cap", () => {
  test("clamps an over-ceiling max_tokens after length learning", () => {
    learnCapFromLengthStop(CMX, FIELDS); // learns 12000

    const out = normalizeRequestForModel(
      { max_tokens: 200000, messages: [{ role: "user", content: "hi" }] },
      CMX,
    );
    expect(out.max_tokens).toBe(12000);
  });

  test("leaves requests at or below the learned cap untouched", () => {
    learnCapFromLengthStop(CMX, FIELDS); // 12000

    const body = { max_tokens: 8000, messages: [{ role: "user", content: "hi" }] };
    const out = normalizeRequestForModel(body, CMX);
    expect(out).toBe(body); // unchanged reference when no clamp/strip/skip
    expect(out.max_tokens).toBe(8000);
  });
});
