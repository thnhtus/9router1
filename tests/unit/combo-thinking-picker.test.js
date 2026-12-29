import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { buildMemberThinkingRows, reconcileThinkingForModel } from "../../src/app/(dashboard)/dashboard/combos/comboThinking.js";
import { getThinkingLevels } from "../../open-sse/providers/thinkingLevels.js";

describe("ComboFormModal per-member thinking picker", () => {
  it("builds one row per member with options and disabled flag", () => {
    const rows = buildMemberThinkingRows(
      ["openai/gpt-5", "openai/gpt-3.5-turbo"],
      { "openai/gpt-5": "high" },
    );
    expect(rows).toHaveLength(2);
    expect(rows[0]).toEqual({
      model: "openai/gpt-5",
      level: "high",
      options: ["Auto", ...getThinkingLevels("openai", "gpt-5")],
      disabled: false,
    });
    expect(rows[1].options).toBeNull();
    expect(rows[1].disabled).toBe(true);
  });

  it("reconciles a member's level when its model string changes", () => {
    expect(reconcileThinkingForModel("high", "openai", "gpt-5")).toBe("high");
    expect(reconcileThinkingForModel("high", "openai", "gpt-3.5-turbo")).toBeNull();
  });

  it("ComboFormModal source wires per-member thinking dropdown + reconcile + save payload", () => {
    const src = fs.readFileSync(
      path.resolve("..", "src/app/(dashboard)/dashboard/combos/page.js"),
      "utf8",
    );
    expect(src).toContain("thinkingOptionsForModel");
    expect(src).toContain("reconcileThinkingForModel");
    expect(src).toContain("modelLabelWithLevel");
    expect(src).toContain("data-testid=\"member-thinking-select\"");
    expect(src).toContain("thinking: cleanThinking");
  });
});
