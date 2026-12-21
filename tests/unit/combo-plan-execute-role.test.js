/**
 * T17: plan-execute role filtering (uses filterPoolForRole from modelGroups.js).
 * planning → reasoning + context >= 128k; execute → tools + context >= 64k.
 */
import { describe, it, expect, vi } from "vitest";

const CAPS = {
  "openai/gpt-4o": { vision: true, reasoning: true, tools: true, search: true, contextWindow: 128000, maxOutput: 4096 },
  "openai/gpt-4o-mini": { vision: true, reasoning: false, tools: true, search: false, contextWindow: 128000, maxOutput: 16384 },
  "anthropic/claude-haiku-3": { vision: true, reasoning: true, tools: false, search: false, contextWindow: 200000, maxOutput: 4096 }
};

vi.mock("open-sse/providers/capabilities.js", () => ({
  getCapabilitiesForModel: vi.fn((provider, model) => CAPS[`${provider}/${model}`] || { vision: false, reasoning: false, tools: false, search: false, contextWindow: 128000, maxOutput: 1024 })
}));
vi.mock("../../src/lib/llmStats.js", () => ({
  readCatalog: vi.fn(() => ({ models: [] })),
  matchCatalog: vi.fn(() => null),
  costTier: vi.fn(() => "unknown")
}));

import { filterPoolForRole } from "../../src/lib/modelGroups.js";

const MODELS = ["openai/gpt-4o", "openai/gpt-4o-mini", "anthropic/claude-haiku-3"];

describe("combo-plan-execute-role (T17)", () => {
  it("planning pool excludes non-reasoning models", async () => {
    const ids = await filterPoolForRole(MODELS, "planning");
    expect(ids).toContain("openai/gpt-4o");
    expect(ids).toContain("anthropic/claude-haiku-3");
    expect(ids).not.toContain("openai/gpt-4o-mini");
  });
  it("execute pool excludes non-tools models", async () => {
    const ids = await filterPoolForRole(MODELS, "execute");
    expect(ids).toContain("openai/gpt-4o");
    expect(ids).toContain("openai/gpt-4o-mini");
    expect(ids).not.toContain("anthropic/claude-haiku-3");
  });
  it("tool-calling pool keeps only tools models", async () => {
    const ids = await filterPoolForRole(MODELS, "tool-calling");
    expect(ids).toContain("openai/gpt-4o");
    expect(ids).toContain("openai/gpt-4o-mini");
    expect(ids).not.toContain("anthropic/claude-haiku-3");
  });
});
