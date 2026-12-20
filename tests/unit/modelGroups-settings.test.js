/**
 * T23/T24: modelGrouping settings defaults + enabled=false gate.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const getSettingsMock = vi.fn(async () => ({}));

vi.mock("../../src/lib/db/repos/settingsRepo.js", () => ({
  getSettings: (...args) => getSettingsMock(...args)
}));

import { isGroupingEnabled, getGroupingSettings } from "../../src/lib/modelGroups.js";

describe("modelGroups settings (T23/T24)", () => {
  beforeEach(() => getSettingsMock.mockReset());

  it("defaults: grouping enabled with spec defaults", async () => {
    const s = await getGroupingSettings();
    expect(s.enabled).toBe(true);
    expect(s.fallbackStrategy).toBe("same-group-then-similar");
    expect(s.contextBuckets).toEqual([128000, 200000, 800000]);
    expect(s.capabilityWeights).toEqual({ vision: 20, reasoning: 15, tools: 15, search: 5 });
    expect(s.maxGroupsPerCombo).toBe(10);
    expect(await isGroupingEnabled()).toBe(true);
  });
  it("modelGrouping.enabled=false disables grouping", async () => {
    getSettingsMock.mockResolvedValueOnce({ modelGrouping: { enabled: false } });
    expect(await isGroupingEnabled()).toBe(false);
    getSettingsMock.mockResolvedValueOnce({ modelGrouping: { enabled: false } });
    const s = await getGroupingSettings();
    expect(s.enabled).toBe(false);
  });
  it("custom contextBuckets override defaults", async () => {
    getSettingsMock.mockResolvedValueOnce({ modelGrouping: { contextBuckets: [64000, 128000] } });
    const s = await getGroupingSettings();
    expect(s.contextBuckets).toEqual([64000, 128000]);
  });
});
