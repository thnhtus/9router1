/**
 * Unit tests for request shape normalization (spec 041 quickstart: "Verify: Unit Tests").
 * Scenarios:
 * - max_tokens clamp (Model A: maxTokensCap=1000, request max_tokens=4000)
 * - tools strip (Model B: toolsSupported=false, request contains tools)
 * - skip on prompt token limit (Model C: promptTokenLimit=12288, request ~38000 tokens)
 * - fail-open when constraints unknown
 */
import { describe, test, expect, beforeEach } from "vitest";
import {
  normalizeRequestForModel,
  registerShapeConstraint,
  clearShapeConstraints,
  getShapeConstraint,
} from "../../open-sse/services/requestShape.js";
import { estimateRequestPromptTokens } from "../../open-sse/services/contextLimitPrecheck.js";

const PROVIDER = "testProvider";

describe("requestShapeNormalization", () => {
  beforeEach(() => {
    clearShapeConstraints();
  });

  test("Model A clamps max_tokens ≤ maxTokensCap (max_tokens 4000, cap 1000)", () => {
    registerShapeConstraint(PROVIDER, "modelA", { maxTokensCap: 1000 });
    const request = { max_tokens: 4000, messages: [{ role: "user", content: "hi" }] };
    const normalized = normalizeRequestForModel(request, "modelA", PROVIDER);
    expect(normalized).not.toBe(request); // body được tạo mới (clamp)
    expect(normalized.max_tokens).toBe(1000);
    expect(normalized.messages).toEqual(request.messages); // các field khác giữ nguyên
  });

  test("Model B strips tools/tool_choice when toolsSupported=false", () => {
    registerShapeConstraint(PROVIDER, "modelB", { toolsSupported: false });
    const request = { tools: [{ type: "function", function: { name: "f" } }], tool_choice: "auto", messages: [] };
    const normalized = normalizeRequestForModel(request, "modelB", PROVIDER);
    expect(normalized).not.toBe(request);
    expect("tools" in normalized).toBe(false);
    expect("tool_choice" in normalized).toBe(false);
    expect("functions" in normalized).toBe(false);
  });

  test("Model C is skipped when estimated tokens exceed promptTokenLimit", () => {
    registerShapeConstraint(PROVIDER, "modelC", { promptTokenLimit: 12288 });
    // ~38000 tokens: 4 chars/token → cần > 49152 chars
    const request = { input: "x".repeat(50000) };
    expect(estimateRequestPromptTokens(request)).toBeGreaterThan(12288);
    const normalized = normalizeRequestForModel(request, "modelC", PROVIDER);
    expect(normalized).toEqual({
      skip: true,
      reason: "prompt_limit",
      model: "modelC",
      provider: PROVIDER,
      estimatedTokens: expect.any(Number),
      limit: 12288,
    });
  });

  test("Fail-open: unknown constraint returns original body unchanged", () => {
    const request = { max_tokens: 4000, tools: [{ type: "function" }] };
    const normalized = normalizeRequestForModel(request, "unknownModel", PROVIDER);
    expect(normalized).toBe(request);
  });

  test("Constraint store registers and retrieves by (provider, model)", () => {
    registerShapeConstraint(PROVIDER, "modelA", { maxTokensCap: 1000, toolsSupported: true, promptTokenLimit: 128000 });
    const c = getShapeConstraint(PROVIDER, "modelA");
    expect(c).not.toBeNull();
    expect(c.maxTokensCap).toBe(1000);
    expect(c.toolsSupported).toBe(true);
    expect(c.promptTokenLimit).toBe(128000);
  });
});
