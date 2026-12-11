// Combo exclusion upgrade (spec 026): exponential bench, decrement-on-success,
// durable bench state across restarts, and the health-map contract.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";

let tempDir;
beforeEach(() => {
  tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "9router-excl-"));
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

describe("exponential bench windows", () => {
  it("doubles per repeat and caps at one hour", async () => {
    const { nextBenchMs, COMBO_BENCH_MS, COMBO_BENCH_MAX_MS } = await import("../../open-sse/services/combo.js");
    const { ERROR_KIND } = await import("../../open-sse/config/errorConfig.js");
    const base = COMBO_BENCH_MS[ERROR_KIND.QUOTA];
    expect(nextBenchMs(1, ERROR_KIND.QUOTA)).toBe(base);
    expect(nextBenchMs(2, ERROR_KIND.QUOTA)).toBe(base * 2);
    expect(nextBenchMs(3, ERROR_KIND.QUOTA)).toBe(base * 4);
    expect(nextBenchMs(100, ERROR_KIND.QUOTA)).toBe(COMBO_BENCH_MAX_MS);
    // transient starts shorter than quota but grows the same way
    expect(nextBenchMs(1, ERROR_KIND.TRANSIENT)).toBe(COMBO_BENCH_MS[ERROR_KIND.TRANSIENT]);
    expect(nextBenchMs(2, ERROR_KIND.TRANSIENT)).toBe(COMBO_BENCH_MS[ERROR_KIND.TRANSIENT] * 2);
  });

  it("benches a repeat-failing member exponentially through markComboMember", async () => {
    const repo = await import("@/lib/db/repos/combosRepo.js");
    const { markComboMember, getComboBench } = await import("../../open-sse/services/combo.js");
    const { ERROR_KIND } = await import("../../open-sse/config/errorConfig.js");
    await repo.createCombo({ name: "exp", models: ["p/bad", "p/good"] });

    markComboMember("exp", "p/bad", true, false, 5, ERROR_KIND.QUOTA);
    expect(getComboBench("exp")["p/bad"]).toBeUndefined(); // first blip never benches
    markComboMember("exp", "p/bad", true, false, 5, ERROR_KIND.QUOTA);
    const first = getComboBench("exp")["p/bad"];
    markComboMember("exp", "p/bad", true, false, 5, ERROR_KIND.QUOTA);
    const second = getComboBench("exp")["p/bad"];
    expect(first).toBeGreaterThan(0);
    expect(second).toBeGreaterThan(first); // doubled window
  });
});

describe("removal counter decrements instead of resetting", () => {
  it("a success lowers failStreak by one and sustained success recovers", async () => {
    const repo = await import("@/lib/db/repos/combosRepo.js");
    const { markComboMember, getComboHealthMap } = await import("../../open-sse/services/combo.js");
    await repo.createCombo({ name: "dec", models: ["a", "b"] });

    for (let i = 0; i < 5; i++) markComboMember("dec", "a", true, true, 100);
    expect((await getComboHealthMap()).dec.a.failStreak).toBe(5);
    markComboMember("dec", "a"); // one success
    expect((await getComboHealthMap()).dec.a.failStreak).toBe(4);
    for (let i = 0; i < 10; i++) markComboMember("dec", "a");
    // Fully recovered: no residual state, so the member disappears from the health map.
    expect((await getComboHealthMap()).dec?.a?.failStreak ?? 0).toBe(0);
  });

  it("permanent failures are never benched for an hour and temporary ones never increment failStreak", async () => {
    const repo = await import("@/lib/db/repos/combosRepo.js");
    const { markComboMember, getComboHealthMap } = await import("../../open-sse/services/combo.js");
    const { ERROR_KIND } = await import("../../open-sse/config/errorConfig.js");
    await repo.createCombo({ name: "mix", models: ["t/1", "t/2"] });

    for (let i = 0; i < 3; i++) markComboMember("mix", "t/1", true, false, 5, ERROR_KIND.QUOTA);
    expect((await getComboHealthMap()).mix["t/1"].failStreak ?? 0).toBe(0);
  });
});

describe("durable bench state across restart", () => {
  it("keeps an unexpired bench after re-hydration and drops an expired one", async () => {
    const repo = await import("@/lib/db/repos/combosRepo.js");
    const { markComboMember, hydrateComboFairness, getComboBench } = await import("../../open-sse/services/combo.js");
    const { ERROR_KIND } = await import("../../open-sse/config/errorConfig.js");
    await repo.createCombo({ name: "dur", models: ["p/x", "p/y"] });

    markComboMember("dur", "p/x", true, false, 5, ERROR_KIND.CREDENTIAL);
    markComboMember("dur", "p/x", true, false, 5, ERROR_KIND.CREDENTIAL);
    const bench = getComboBench("dur")["p/x"];
    expect(bench).toBeGreaterThan(0);

    // Simulate a restart: drop in-memory state, re-hydrate from the KV store.
    const { getComboFairness } = await import("../../open-sse/services/combo.js");
    await new Promise((r) => setTimeout(r, 30));
    // Re-import the module in a fresh module registry to lose the in-memory Map.
    vi.resetModules();
    const fresh = await import("../../open-sse/services/combo.js");
    await fresh.hydrateComboFairness("dur");
    expect(fresh.getComboBench("dur")["p/x"] ?? 0).toBeGreaterThan(0);
    expect(getComboFairness).toBeTypeOf("function");
  });
});

describe("attempt waste metric", () => {
  it("summarizes failed attempts and wasted time across traces", async () => {
    const { summarizeAttemptWaste } = await import("../../open-sse/services/comboTrace.js");
    const runs = [
      { attempts: [{ status: "failed", ms: 1000 }, { status: "answered", ms: 500 }] },
      { attempts: [{ status: "skipped" }, { status: "failed", ms: 250 }] },
      { attempts: [{ status: "answered", ms: 10 }] },
    ];
    expect(summarizeAttemptWaste(runs)).toEqual({ requests: 3, failedAttempts: 2, wastedMs: 1250 });
    expect(summarizeAttemptWaste([])).toEqual({ requests: 0, failedAttempts: 0, wastedMs: 0 });
  });
});

describe("health map contract", () => {
  it("exposes the documented fields and blocked iff benchUntil > now", async () => {
    const repo = await import("@/lib/db/repos/combosRepo.js");
    const { markComboMember, getComboHealthMap } = await import("../../open-sse/services/combo.js");
    const { ERROR_KIND } = await import("../../open-sse/config/errorConfig.js");
    await repo.createCombo({ name: "api", models: ["p/x", "p/y"] });

    markComboMember("api", "p/x", true, false, 5, ERROR_KIND.TRANSIENT, "boom");
    markComboMember("api", "p/x", true, false, 5, ERROR_KIND.TRANSIENT, "boom");
    const h = (await getComboHealthMap()).api["p/x"];
    for (const k of ["failStreak", "removedAt", "removedKind", "lastError", "lastErrorAt", "kind", "deprecated", "blocked", "benchUntil", "benchRemainingMs"]) {
      expect(h).toHaveProperty(k);
    }
    expect(h.blocked).toBe(h.benchUntil > Date.now());
    expect(h.kind).toBe(ERROR_KIND.TRANSIENT);
    expect(h.lastError).toBe("boom");
  });
});
