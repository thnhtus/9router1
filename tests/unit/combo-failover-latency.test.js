import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

let tempDir;
beforeEach(() => {
  tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "9router-failover-"));
  process.env.DATA_DIR = tempDir;
  delete global._dbAdapter;
  vi.resetModules();
});
afterEach(() => {
  try { global._dbAdapter?.instance?.close?.(); } catch {}
  delete global._dbAdapter;
  vi.resetModules();
  fs.rmSync(tempDir, { recursive: true, force: true });
});

describe("combo failover latency helpers", () => {
  it("benchOrdered skips benched members when healthy ones exist", async () => {
    const { markComboMember, benchOrdered } = await import("../../open-sse/services/combo.js");
    const combo = "skipCombo";
    const models = ["m1", "m2"];
    await markComboMember(combo, "m1", true, false, 5, "TRANSIENT", "boom");
    await markComboMember(combo, "m1", true, false, 5, "TRANSIENT", "boom");
    const ordered = benchOrdered(models, combo, null, Date.now(), true);
    expect(ordered).toEqual(["m2"]);
  });

  it("benchOrdered keeps benched members as fallback when no healthy member", async () => {
    const { markComboMember, benchOrdered } = await import("../../open-sse/services/combo.js");
    const combo = "fallbackCombo";
    const models = ["m1"];
    await markComboMember(combo, "m1", true, false, 5, "TRANSIENT", "boom");
    await markComboMember(combo, "m1", true, false, 5, "TRANSIENT", "boom");
    const ordered = benchOrdered(models, combo, null, Date.now(), true);
    expect(ordered).toEqual(["m1"]);
  });
});