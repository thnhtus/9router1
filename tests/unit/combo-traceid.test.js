/**
 * Spec 041 US4: one traceId per request; all attempts of the request share it,
 * and usageHistory rows created inside an attempt's ALS context carry the traceId.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";

let tempDir;
beforeEach(() => {
  tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "9router-traceid-"));
  process.env.DATA_DIR = tempDir;
  delete global._dbAdapter;
  delete global.__comboTraces;
  delete global.__comboTraceAls;
  vi.resetModules();
});
afterEach(() => {
  try { global._dbAdapter?.instance?.close?.(); } catch {}
  delete global._dbAdapter;
  delete global.__comboTraces;
  delete global.__comboTraceAls;
  fs.rmSync(tempDir, { recursive: true, force: true });
});

describe("spec 041 US4 traceId", () => {
  it("startComboTrace stamps traceId on the run and every attempt", async () => {
    const { startComboTrace, listComboTraces } = await import("../../open-sse/services/comboTrace.js");
    const t = startComboTrace("c1", "fallback", ["m1", "m2"]);
    const run = listComboTraces().find((r) => r.combo === "c1");
    expect(run).toBeTruthy();
    expect(typeof run.traceId).toBe("string");
    expect(run.traceId.length).toBeGreaterThan(0);
    for (const a of run.attempts) expect(a.traceId).toBe(run.traceId);
  });

  it("getCurrentTraceId returns the active run's traceId inside trace.run ALS context", async () => {
    const { startComboTrace, getCurrentTraceId } = await import("../../open-sse/services/comboTrace.js");
    const t = startComboTrace("c1", "fallback", ["m1"]);
    let seen = null;
    await t.run(0, async () => { seen = getCurrentTraceId(); });
    expect(seen).toBeTruthy();
    const run = (await import("../../open-sse/services/comboTrace.js")).listComboTraces().find((r) => r.combo === "c1");
    expect(seen).toBe(run.traceId);
  });

  it("saveRequestUsage inside an attempt ALS context stores traceId in usageHistory", async () => {
    const { startComboTrace, listComboTraces } = await import("../../open-sse/services/comboTrace.js");
    const db = await import("@/lib/db/index.js");
    await db.initDb();
    const t = startComboTrace("c1", "fallback", ["m1"]);
    await t.run(0, async () => {
      await db.saveRequestUsage({
        provider: "p1",
        model: "m1",
        tokens: { prompt_tokens: 5, completion_tokens: 2 },
        status: "ok",
      });
    });
    const run = listComboTraces().find((r) => r.combo === "c1");
    expect(run).toBeTruthy();
    const rows = await db.getUsageHistory();
    expect(rows.length).toBe(1);
    expect(rows[0].traceId).toBe(run.traceId);
  });
});
