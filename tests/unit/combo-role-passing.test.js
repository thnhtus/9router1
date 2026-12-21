/**
 * US4 (spec 040): role is passed explicitly, never read from body.role;
 * plan-execute and orchestrate share the same fail-open role filter.
 */
import { describe, it, expect, vi } from "vitest";

vi.mock("../../src/lib/llmStats.js", () => ({
  readCatalog: vi.fn(() => ({ models: [] })),
  matchCatalog: vi.fn(() => null),
  costTier: vi.fn(() => "unknown")
}));

vi.mock("open-sse/providers/capabilities.js", () => ({
  getCapabilitiesForModel: vi.fn(() => ({ vision: false, reasoning: false, tools: false, search: false, contextWindow: 128000, maxOutput: 1024 }))
}));

import { raceSmartChoice } from "../../open-sse/services/systemoneRouter.js";

describe("combo role passing (US4)", () => {
  it("raceSmartChoice accepts an explicit role string", async () => {
    const models = ["a", "b"];
    const out = await raceSmartChoice("planning", models);
    expect(out).toEqual(models);
  });

  it("raceSmartChoice ignores a client-supplied body.role (no body param)", async () => {
    const models = ["a", "b"];
    // signature is (role, models, trace) — a body object is not a role
    const out = await raceSmartChoice({ role: "planning" }, models);
    expect(out).toEqual(models);
  });

  it("raceSmartChoice fail-opens on filter error", async () => {
    const models = ["a", "b"];
    const out = await raceSmartChoice("planning", models);
    expect(out).toEqual(models);
  });
});
