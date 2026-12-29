import { describe, expect, it } from "vitest";
import { parseComboThinking, thinkingMapForModel } from "../../src/lib/db/repos/comboThinking.js";

describe("parseComboThinking", () => {
  it("returns null for null / undefined / legacy values", () => {
    expect(parseComboThinking(null)).toBeNull();
    expect(parseComboThinking(undefined)).toBeNull();
    expect(parseComboThinking("")).toBeNull();
    expect(parseComboThinking("not json")).toBeNull();
  });

  it("parses a valid map, keeping null/auto/specific levels", () => {
    const raw = JSON.stringify({
      "openai/gpt-5": "high",
      "anthropic/claude-sonnet-4.5": null,
      "openai/gpt-4o-mini": "auto",
    });
    expect(parseComboThinking(raw)).toEqual({
      "openai/gpt-5": "high",
      "anthropic/claude-sonnet-4.5": null,
      "openai/gpt-4o-mini": "auto",
    });
  });

  it("rejects arrays and nested objects / invalid values", () => {
    expect(parseComboThinking(["openai/gpt-5"])).toBeNull();
    expect(parseComboThinking(JSON.stringify({ "openai/gpt-5": { level: "high" } }))).toBeNull();
    expect(parseComboThinking(JSON.stringify({ "": "high" }))).toBeNull();
    expect(parseComboThinking(JSON.stringify({ "openai/gpt-5": ["high"] }))).toBeNull();
    // mixed valid + invalid: valid entries survive, invalid ones dropped
    expect(parseComboThinking({ "openai/gpt-5": "high", "x/y": { bad: 1 } })).toEqual({ "openai/gpt-5": "high" });
  });
});

describe("thinkingMapForModel", () => {
  it("filters to active models and maps auto/null/absent to null", () => {
    const thinking = {
      "openai/gpt-5": "high",
      "anthropic/claude-sonnet-4.5": "auto",
      "not-in-combo/model": "low",
    };
    expect(thinkingMapForModel(["openai/gpt-5", "anthropic/claude-sonnet-4.5", "openai/gpt-4o-mini"], thinking)).toEqual({
      "openai/gpt-5": "high",
      "anthropic/claude-sonnet-4.5": null,
      "openai/gpt-4o-mini": null,
    });
  });

  it("returns empty object for empty/absent models or thinking", () => {
    expect(thinkingMapForModel([], { "a/b": "high" })).toEqual({});
    expect(thinkingMapForModel(["a/b"], null)).toEqual({ "a/b": null });
  });
});
