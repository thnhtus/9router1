/**
 * T19/T21: augmentModelsWithSmartPool(models, { role }) filters via
 * filterPoolForRole + role-filter trace; raceSmartChoice(body, models)
 * extracts role from body and filters.
 */
import { describe, it, expect, vi } from "vitest";

const filterPoolForRoleMock = vi.fn(async (models, role) => {
  // simplified role filter: "planning" requires reasoning capability flag
  return models.filter((m) => m !== "openai/gpt-4o-mini");
});

vi.mock("../../src/lib/modelGroups.js", () => ({
  filterPoolForRole: (...args) => filterPoolForRoleMock(...args)
}));

import { augmentModelsWithSmartPool } from "../../open-sse/services/smartAutoPool.js";
import { raceSmartChoice } from "../../open-sse/services/systemoneRouter.js";

describe("smart routing role filter (T19/T21)", () => {
  it("augmentModelsWithSmartPool with options.role filters and traces role-filter", async () => {
    const models = ["a", "b", "openai/gpt-4o-mini"];
    const trace = { note: vi.fn() };
    const out = await augmentModelsWithSmartPool(models, { role: "planning", trace });
    expect(out).toEqual(["a", "b"]);
    expect(trace.note).toHaveBeenCalledWith("role-filter", expect.objectContaining({ role: "planning", inputCount: 3 }));
  });
  it("raceSmartChoice extracts role from body and filters", async () => {
    const models = ["a", "b", "openai/gpt-4o-mini"];
    const out = await raceSmartChoice({ role: "planning" }, models);
    expect(out).toEqual(["a", "b"]);
  });
  it("raceSmartChoice without role returns models unchanged", async () => {
    const models = ["a", "b"];
    const out = await raceSmartChoice({}, models);
    expect(out).toEqual(models);
  });
  it("raceSmartChoice fail-open on filterPoolForRole throwing", async () => {
    filterPoolForRoleMock.mockImplementationOnce(async () => { throw new Error("boom"); });
    const models = ["a", "b"];
    const out = await raceSmartChoice({ role: "planning" }, models);
    expect(out).toEqual(models);
  });
});
