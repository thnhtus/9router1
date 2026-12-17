import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

let tempDir;
beforeEach(() => {
  tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "9router-036-"));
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
  vi.resetModules();
  fs.rmSync(tempDir, { recursive: true, force: true });
});

describe("combo trace level (036)", () => {
  it("startComboTrace records top-level level + levelSource and persists them", async () => {
    const { startComboTrace, listComboTraces } = await import("../../open-sse/services/comboTrace.js");
    const { appendComboTrace, listRecentComboTraces } = await import("../../src/lib/db/repos/comboTracesRepo.js");
    const t = startComboTrace("c1", "fallback", ["m1"], { level: "L3", levelSource: "heuristic" });
    expect(t).toBeTruthy();
    // finish the run so it persists
    t.finish(0, 200, null, "ok");
    await new Promise((r) => setTimeout(r, 150));
    const mem = listComboTraces().find((r) => r.combo === "c1");
    expect(mem.level).toBe("L3");
    expect(mem.levelSource).toBe("heuristic");
    const rows = await listRecentComboTraces(10);
    const row = rows.find((r) => r.combo === "c1");
    expect(row.level).toBe("L3");
    expect(row.levelSource).toBe("heuristic");
  });

  it("rowToTrace keeps legacy rows null (no level fields)", async () => {
    const { appendComboTrace, listRecentComboTraces } = await import("../../src/lib/db/repos/comboTracesRepo.js");
    await appendComboTrace({ combo: "legacy", strategy: "fallback", status: "answered", cost: 0, attempts: [], startedAt: Date.now(), endedAt: Date.now() });
    const rows = await listRecentComboTraces(10);
    const row = rows.find((r) => r.combo === "legacy");
    expect(row.level).toBeNull();
    expect(row.levelSource).toBeNull();
  });

  it("normalizeLevel maps inputs and defaults invalid to L3", async () => {
    const { normalizeLevel, canonicalLevelSource } = await import("../../open-sse/services/combo.js");
    expect(normalizeLevel("L1")).toBe("L1");
    expect(normalizeLevel(4)).toBe("L4");
    expect(normalizeLevel("L4")).toBe("L4");
    expect(normalizeLevel("nope")).toBe("L3");
    expect(normalizeLevel(undefined)).toBe("L3");
    expect(canonicalLevelSource("router")).toBe("router");
    expect(canonicalLevelSource("fast-path")).toBe("fast-path");
    expect(canonicalLevelSource("bogus")).toBe("heuristic");
  });

  it("summarizeTraces buckets by level and unknown", async () => {
    const { summarizeTraces } = await import("../../open-sse/services/comboTrace.js");
    const now = 1_000_000;
    const runs = [
      { combo: "a", level: "L1", levelSource: "heuristic", startedAt: now - 100, endedAt: now - 50 },
      { combo: "a", level: "L4", levelSource: "router", startedAt: now - 500, endedAt: now },
      { combo: "b", level: null, levelSource: null, startedAt: now - 20, endedAt: now },
    ];
    const { byLevel, byComboLevel } = summarizeTraces(runs, now);
    expect(byLevel.L1.count).toBe(1);
    expect(byLevel.L1.avgMs).toBe(50);
    expect(byLevel.L4.count).toBe(1);
    expect(byLevel.L4.maxMs).toBe(500);
    expect(byLevel.unknown.count).toBe(1);
    expect(byComboLevel.a.L1.count).toBe(1);
    expect(byComboLevel.a.L4.count).toBe(1);
  });

  it("summarizeTraces tolerates legacy ISO timestamps and malformed rows", async () => {
    const { summarizeTraces } = await import("../../open-sse/services/comboTrace.js");
    const now = Date.parse("2026-12-17T00:00:10.000Z");
    const runs = [
      { combo: "a", level: "L2", startedAt: "2026-12-17T00:00:00.000Z", endedAt: "2026-12-17T00:00:04.000Z" },
      { combo: "a", level: null, startedAt: null, endedAt: null },
    ];
    const { byLevel } = summarizeTraces(runs, now);
    expect(byLevel.L2.count).toBe(1);
    expect(byLevel.L2.avgMs).toBe(4000);
    expect(byLevel.L2.maxMs).toBe(4000);
    expect(byLevel.unknown.count).toBe(1);
    expect(byLevel.unknown.avgMs).toBeNull();
    expect(summarizeTraces([], now).byLevel.L1).toEqual({ count: 0, avgMs: null, maxMs: null });
  });
});

describe("combo trace provenance with Jev (036 US2)", () => {
  const log = { info: () => {}, warn: () => {}, debug: () => {}, error: () => {} };
  const okResponse = (content = "ok") => {
    const json = { choices: [{ message: { role: "assistant", content } }] };
    const make = () => ({ ok: true, status: 200, headers: new Headers({ "content-type": "application/json" }), clone: make, json: async () => json });
    return make();
  };

  const runSmart = async (resolveSmartChoice, body) => {
    const { handleComboChat, clearStickyComboSession } = await import("../../open-sse/services/combo.js");
    const { listComboTraces } = await import("../../open-sse/services/comboTrace.js");
    clearStickyComboSession("prov-combo", "s-prov");
    await handleComboChat({
      body,
      models: ["p/a", "p/b"],
      handleSingleModel: async () => okResponse("answer"),
      log,
      comboName: "prov-combo",
      comboStrategy: "smart",
      sessionId: "s-prov",
      resolveSmartChoice,
    });
    return listComboTraces().find((r) => r.combo === "prov-combo");
  };

  it("records router provenance when Jev answers within the wait window", async () => {
    const run = await runSmart(async () => ({ choice: "p/a", confidence: 0.9, level: 4, source: "router" }),
      { messages: [{ role: "user", content: "Implement a multi-step migration with schema changes" }] });
    expect(run.level).toBe("L4");
    expect(run.levelSource).toBe("router");
  });

  it("records fast-path provenance for the trivial-prompt router shortcut", async () => {
    const run = await runSmart(async () => ({ choice: "p/a", confidence: 0.95, level: 1, source: "fast-path" }),
      { messages: [{ role: "user", content: "hi" }] });
    expect(run.level).toBe("L1");
    expect(run.levelSource).toBe("fast-path");
  });

  it("records heuristic provenance when Jev returns nothing", async () => {
    const run = await runSmart(async () => null, { messages: [{ role: "user", content: "hi" }] });
    expect(run.level).toBe("L1");
    expect(run.levelSource).toBe("heuristic");
  });

  it("records heuristic provenance when Jev throws and still answers", async () => {
    const { handleComboChat, clearStickyComboSession } = await import("../../open-sse/services/combo.js");
    const { listComboTraces } = await import("../../open-sse/services/comboTrace.js");
    clearStickyComboSession("prov-combo-err", "s-err");
    const res = await handleComboChat({
      body: { messages: [{ role: "user", content: "fix the typo" }] },
      models: ["p/a", "p/b"],
      handleSingleModel: async () => okResponse("answer"),
      log,
      comboName: "prov-combo-err",
      comboStrategy: "smart",
      sessionId: "s-err",
      resolveSmartChoice: async () => { throw new Error("jev down"); },
    });
    expect(res.ok).toBe(true);
    const run = listComboTraces().find((r) => r.combo === "prov-combo-err");
    expect(run.level).toBe("L2"); // simple edit heuristic
    expect(run.levelSource).toBe("heuristic");
  });
});
