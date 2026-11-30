import { describe, it, expect } from "vitest";
import { applyContextBudget, estimateTokens } from "../../open-sse/services/contextBudget.js";

function longText(n = 2000) {
  return "x".repeat(n);
}

describe("applyContextBudget history folding", () => {
  it("folds old user/assistant turns but keeps the latest turns whole", () => {
    const body = {
      messages: [
        { role: "system", content: "You are a helpful assistant." },
        { role: "user", content: longText() },      // old turn → foldable
        { role: "assistant", content: longText() }, // old turn → foldable
        { role: "user", content: longText(500) },   // recent → kept
        { role: "assistant", content: longText(500) }, // recent → kept
      ],
    };
    const res = applyContextBudget(body, {
      budgetTokens: 100,
      keepHistory: 2,
      historyCapChars: 100,
      foldHistory: true,
    });
    expect(res.applied).toBe(true);
    expect(res.foldedHistory).toBe(2);
    expect(res.foldedToolResults).toBe(0);
    // System untouched
    expect(body.messages[0].content).toBe("You are a helpful assistant.");
    // Old turns truncated with the history marker, ends preserved
    expect(body.messages[1].content).toBe("x".repeat(100) + "\n...[truncated by context-budget: older turn]");
    expect(body.messages[2].content).toBe("x".repeat(100) + "\n...[truncated by context-budget: older turn]");
    // Recent turns remain verbatim
    expect(body.messages[3].content).toBe(longText(500));
    expect(body.messages[4].content).toBe(longText(500));
  });

  it("does not fold tool results or tool_call/function_call_output pairing messages", () => {
    const toolResult = { role: "tool", content: longText(), tool_call_id: "call_1" };
    const tc = { role: "assistant", content: "", tool_calls: [{ id: "call_1", type: "function", function: { name: "f", arguments: "{}" } }] };
    const fc = { role: "tool", type: "function_call_output", output: longText(), tool_call_id: "call_1" };
    const body = { messages: [tc, toolResult, fc, { role: "user", content: longText() }, { role: "user", content: longText(200) }] };
    const res = applyContextBudget(body, { budgetTokens: 100, historyCapChars: 100, keepHistory: 1, keepToolResults: 0 });
    // tool results are folded via pass 1, but pairing message (tool_calls) is left alone
    expect(res.foldedToolResults).toBeGreaterThan(0);
    expect(tc.content).toBe("");
    expect(tc.tool_calls).toHaveLength(1);
    // function_call_output is a tool-result message → folded by pass 1
    expect(fc.output.length).toBeLessThan(longText().length);
    // the single user turn is foldable and gets folded as history
    expect(res.foldedHistory).toBe(1);
  });

  it("skips history folding entirely when foldHistory is false", () => {
    const body = { messages: [{ role: "user", content: longText() }, { role: "assistant", content: longText() }] };
    const res = applyContextBudget(body, { budgetTokens: 100, foldHistory: false, keepHistory: 1 });
    expect(res.foldedHistory).toBe(0);
    expect(res.applied).toBe(false);
    expect(body.messages[0].content).toBe(longText());
  });

  it("keeps the last keepHistory turns verbatim even if they are very long", () => {
    const lastTwoText = longText(5000);
    const body = {
      messages: [
        { role: "user", content: longText() },
        { role: "assistant", content: lastTwoText },
        { role: "user", content: lastTwoText },
      ],
    };
    const res = applyContextBudget(body, { budgetTokens: 100, keepHistory: 2, historyCapChars: 50 });
    expect(res.foldedHistory).toBe(1);
    expect(body.messages[1].content).toBe(lastTwoText);
    expect(body.messages[2].content).toBe(lastTwoText);
  });

  it("returns an applied:false result when already within the token budget", () => {
    const body = { messages: [{ role: "user", content: "hi" }, { role: "assistant", content: "hello" }] };
    const res = applyContextBudget(body, { budgetTokens: 10000 });
    expect(res.applied).toBe(false);
    expect(res.folded).toBe(0);
    expect(res.after).toBeLessThanOrEqual(10000);
    expect(estimateTokens(body)).toBe(res.after);
  });
});
