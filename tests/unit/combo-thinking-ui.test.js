import { describe, expect, it } from "vitest";
import { getThinkingLevels } from "../../open-sse/providers/thinkingLevels.js";
import {
  thinkingOptionsForModel,
  modelLabelWithLevel,
  reconcileThinkingForModel,
} from "../../src/app/(dashboard)/dashboard/combos/comboThinking.js";

describe("combo thinking UI helpers", () => {
  it("thinkingOptionsForModel returns Auto + valid levels", () => {
    const levels = getThinkingLevels("openai", "gpt-5");
    const opts = thinkingOptionsForModel("openai/gpt-5");
    expect(opts).toEqual(["Auto", ...levels]);
    expect(thinkingOptionsForModel("openai/gpt-3.5-turbo")).toBeNull();
  });

  it("modelLabelWithLevel appends (level) only for a specific level", () => {
    expect(modelLabelWithLevel("openai/gpt-5", "high")).toBe("openai/gpt-5 (high)");
    expect(modelLabelWithLevel("openai/gpt-5", null)).toBe("openai/gpt-5");
    expect(modelLabelWithLevel("openai/gpt-5", "auto")).toBe("openai/gpt-5");
  });

  it("reconcileThinkingForModel keeps a valid level and resets an invalid one to Auto", () => {
    expect(reconcileThinkingForModel("high", "openai", "gpt-5")).toBe("high");
    expect(reconcileThinkingForModel("bogus", "openai", "gpt-5")).toBeNull();
    expect(reconcileThinkingForModel("high", "openai", "gpt-3.5-turbo")).toBeNull();
    expect(reconcileThinkingForModel(null, "openai", "gpt-5")).toBeNull();
  });
});
