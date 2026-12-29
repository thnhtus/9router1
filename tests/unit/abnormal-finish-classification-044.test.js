// Spec 044: terminal finish-reason classification + capacity error rule.
// Locks the shared vocabulary used by emptyFailover (pre-commit) and
// streamingHandler (post-commit evidence/logging) without touching combo WIP.
import { describe, expect, it } from "vitest";
import {
  isRetryableAbnormalFinish,
  NO_RETRY_EMPTY_FINISH,
  OPENAI_FINISH,
  RETRYABLE_ABNORMAL_FINISH_REASONS,
} from "../../open-sse/translator/schema/finishReasons.js";
import { checkFallbackError } from "../../open-sse/services/accountFallback.js";
import { ERROR_KIND, ERROR_RULES } from "../../open-sse/config/errorConfig.js";

describe("isRetryableAbnormalFinish — capacity/abnormal terminals", () => {
  it("names the DeepSeek capacity terminal", () => {
    expect(OPENAI_FINISH.INSUFFICIENT_SYSTEM_RESOURCE).toBe("insufficient_system_resource");
    expect(RETRYABLE_ABNORMAL_FINISH_REASONS.has("insufficient_system_resource")).toBe(true);
  });

  it.each([
    "insufficient_system_resource",
    "Insufficient_System_Resource", // case-insensitive
    "other",
    "OTHER",
    "failed",
    "incomplete",
    "malformed_function_call",
    "unexpected_tool_call",
  ])("classifies %p as retryable abnormal", (reason) => {
    expect(isRetryableAbnormalFinish(reason)).toBe(true);
  });

  it.each([
    "stop",
    "end_turn",
    "completed",
    "tool_calls",
    "tool_use",
    "length",
    "max_tokens",
    "max_output_tokens",
    "stop_sequence",
    "content_filter",
    "refusal",
    "SAFETY",
    "RECITATION",
    "recitation",
    "",
    null,
    undefined,
    // Unknown arbitrary future reason stays conservative (not a known abnormal terminal).
    "some_future_clean_reason",
  ])("does NOT classify %p as retryable abnormal", (reason) => {
    expect(isRetryableAbnormalFinish(reason)).toBe(false);
  });

  it("keeps content_filter as an explicit no-retry empty finish", () => {
    expect(NO_RETRY_EMPTY_FINISH.has(OPENAI_FINISH.CONTENT_FILTER)).toBe(true);
    expect(isRetryableAbnormalFinish("content_filter")).toBe(false);
    expect(isRetryableAbnormalFinish("refusal")).toBe(false);
  });
});

describe("ERROR_RULES / checkFallbackError — capacity wording and 4xx scope", () => {
  it("has a backoff rule for insufficient_system_resource / resource exhausted", () => {
    const match = ERROR_RULES.find(
      (r) => r.text && r.text.includes("insufficient_system_resource"),
    );
    expect(match).toBeTruthy();
    expect(match.backoff).toBe(true);
    expect([ERROR_KIND.QUOTA, ERROR_KIND.TRANSIENT]).toContain(match.kind);
  });

  it("rotates with cooldown when the capacity code surfaces as an upstream error", () => {
    const result = checkFallbackError(503, "insufficient_system_resource");
    expect(result.shouldFallback).toBe(true);
    expect(result.kind).toBe(ERROR_KIND.QUOTA);
    expect(result.cooldownMs).toBeGreaterThan(0);
  });

  it("does not cool a healthy credential for a request-scoped 400 (no regression)", () => {
    const result = checkFallbackError(
      400,
      JSON.stringify({ error: { message: "maximum context length exceeded for this request" } }),
    );
    expect(result).toMatchObject({
      shouldFallback: false,
      requestScoped: true,
      kind: ERROR_KIND.REQUEST,
    });
  });
});
