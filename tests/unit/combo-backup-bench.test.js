// Combo backup health ordering when Jev is unavailable: failed members must stop leading.
//
// Covers the no-Jev paths of open-sse/services/combo.js:
//  - benchOrdered()      -> shuffle OFF (fair=false)
//  - fairnessOrdered()   -> shuffle ON
// Both must demote a failing member without any Jev/resolveSmartChoice answer.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";

const noopLog = { info: () => {}, warn: () => {}, debug: () => {}, error: () => {} };

let tempDir;
beforeEach(() => {
  tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "9router-bench-"));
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

const okJson = () =>
  new Response(JSON.stringify({ choices: [{ index: 0, message: { role: "assistant", content: "ok" }, finish_reason: "stop" }] }), {
    status: 200,
    headers: { "content-type": "application/json" },
  });
const errJson = (status, message) =>
  new Response(JSON.stringify({ error: { message } }), { status, headers: { "content-type": "application/json" } });

// One combo turn: returns the ordered list of members that were actually attempted.
async function turn({ combo, comboStrategy = "fallback", smartPolicy = "smart", shuffle = false, behavior }) {
  const { handleComboChat } = await import("../../open-sse/services/combo.js");
  const attempts = [];
  const res = await handleComboChat({
    body: { messages: [{ role: "user", content: "hi" }] },
    models: combo,
    // No resolveSmartChoice: exactly the "Jev paused / unreachable" case.
    resolveSmartChoice: null,
    comboStrategy,
    smartPolicy,
    shuffle,
    comboName: "benchCombo",
    log: noopLog,
    handleSingleModel: async (_body, model) => {
      attempts.push(model);
      return behavior(model);
    },
  });
  await res.text().catch(() => {});
  return attempts;
}

describe("combo backup ordering without Jev", () => {
  it("demotes a failed 5xx member to the back immediately (shuffle OFF)", async () => {
    const repo = await import("@/lib/db/repos/combosRepo.js");
    const { getComboBench, COMBO_BENCH_MIN_FAILS, markComboMember } = await import("../../open-sse/services/combo.js");
    const { ERROR_KIND } = await import("../../open-sse/config/errorConfig.js");
    await repo.createCombo({ name: "benchCombo", models: ["p1/bad", "p2/good"] });

    const behavior = (m) => (m === "p1/bad" ? errJson(500, "boom") : okJson());

    expect(await turn({ combo: ["p1/bad", "p2/good"], behavior })).toEqual(["p1/bad", "p2/good"]);
    expect(getComboBench("benchCombo")).toEqual({}); // one blip never benches/skips

    // Second turn: the failed member is at the back immediately, so good answers first.
    expect(await turn({ combo: ["p1/bad", "p2/good"], behavior })).toEqual(["p2/good"]);
    expect(getComboBench("benchCombo")).toEqual({});
    // A second failure still benches (skip-benched can hold it as fallback).
    markComboMember("benchCombo", "p1/bad", true, false, 5, ERROR_KIND.TRANSIENT, "boom");
    expect(getComboBench("benchCombo")["p1/bad"]).toBeGreaterThan(0);
    expect(COMBO_BENCH_MIN_FAILS).toBe(2);
  });

  it("demotes a failed 429/quota member to the back immediately (shuffle OFF)", async () => {
    const repo = await import("@/lib/db/repos/combosRepo.js");
    const { getComboBench, benchMsFor } = await import("../../open-sse/services/combo.js");
    const { ERROR_KIND } = await import("../../open-sse/config/errorConfig.js");
    await repo.createCombo({ name: "benchCombo", models: ["p1/bad", "p2/good"] });

    // 429 "rate limit" classifies as QUOTA; the hold outlasts the transient window.
    expect(benchMsFor(ERROR_KIND.QUOTA)).toBeGreaterThan(0);
    const behavior = (m) => (m === "p1/bad" ? errJson(429, "rate limit exceeded") : okJson());

    expect(await turn({ combo: ["p1/bad", "p2/good"], behavior })).toEqual(["p1/bad", "p2/good"]);
    expect(getComboBench("benchCombo")).toEqual({}); // one blip never benches

    // Failed member moved to the back on the very next turn.
    expect(await turn({ combo: ["p1/bad", "p2/good"], behavior })).toEqual(["p2/good"]);
    expect(getComboBench("benchCombo")).toEqual({});
  });

  it("demotes a member that THROWS (transport fault) to the back immediately", async () => {
    const repo = await import("@/lib/db/repos/combosRepo.js");
    const { getComboBench } = await import("../../open-sse/services/combo.js");
    await repo.createCombo({ name: "benchCombo", models: ["p1/bad", "p2/good"] });

    const behavior = (m) => {
      if (m === "p1/bad") throw new Error("socket hang up");
      return okJson();
    };

    expect(await turn({ combo: ["p1/bad", "p2/good"], behavior })).toEqual(["p1/bad", "p2/good"]);
    expect(getComboBench("benchCombo")).toEqual({});
    // Thrown member is demoted immediately — next turn good answers first.
    expect(await turn({ combo: ["p1/bad", "p2/good"], behavior })).toEqual(["p2/good"]);
  });

  it("a quota hold outlives the fairness error window and is reported as blocked", async () => {
    const { markComboMember, fairnessOrdered, getComboHealthMap } = await import("../../open-sse/services/combo.js");
    const { ERROR_KIND } = await import("../../open-sse/config/errorConfig.js");
    const repo = await import("@/lib/db/repos/combosRepo.js");
    const c = `restart-${Math.random()}`;
    // Health is only surfaced for combos that still exist in the DB.
    await repo.createCombo({ name: c, models: ["a", "b"] });
    markComboMember(c, "a", true, false, 5, ERROR_KIND.QUOTA, "429 rate limit");
    markComboMember(c, "a", true, false, 5, ERROR_KIND.QUOTA, "429 rate limit");
    const health = (await getComboHealthMap())[c].a;
    expect(health.blocked).toBe(true);
    expect(health.kind).toBe(ERROR_KIND.QUOTA);
    expect(health.lastError).toContain("429");

    // Far beyond FAIR_ERR_TURNS the error bucket would forget it; the bench must still demote.
    for (let i = 0; i < 10; i++) markComboMember(c, "b", false, false, 5);
    expect(fairnessOrdered(["a", "b"], c)[0]).toBe("b");
  });

  it("shuffle ON: fairness demotes the same 429 member without Jev", async () => {
    const { markComboMember, fairnessOrdered } = await import("../../open-sse/services/combo.js");
    const { ERROR_KIND } = await import("../../open-sse/config/errorConfig.js");
    const c = `fair-${Math.random()}`;
    markComboMember(c, "a", true, false, 5, ERROR_KIND.QUOTA);
    expect(fairnessOrdered(["a", "b"], c)).toEqual(["b", "a"]);
    // A success clears it from the error bucket within FAIR_ERR_TURNS turns.
    markComboMember(c, "a", false, false, 5);
    expect(fairnessOrdered(["a", "b"], c)).toContain("a");
  });

  it("deleting a combo drops its health and its persisted fairness row", async () => {
    const { markComboMember, getComboHealthMap, purgeComboHealth, getComboFairness } = await import("../../open-sse/services/combo.js");
    const { ERROR_KIND } = await import("../../open-sse/config/errorConfig.js");
    const repo = await import("@/lib/db/repos/combosRepo.js");
    const c = `del-${Math.random()}`;
    const combo = await repo.createCombo({ name: c, models: ["a", "b"] });
    markComboMember(c, "a", true, false, 5, ERROR_KIND.CREDENTIAL, "401 bad key");
    markComboMember(c, "a", true, false, 5, ERROR_KIND.CREDENTIAL, "401 bad key");
    expect((await getComboHealthMap())[c]?.a?.blocked).toBe(true);

    await repo.deleteCombo(combo.id);
    // A deleted combo must not keep showing a stale block on the dashboard.
    expect((await getComboHealthMap())[c]).toBeUndefined();

    await purgeComboHealth(c);
    expect(getComboFairness(c)).toBeNull();
  });

  it("falls back to fallbackPool when primary combo members fail and demotes benched pool models", async () => {
    const { handleComboChat, markComboMember, clearComboMemberHealth } = await import("../../open-sse/services/combo.js");
    const { ERROR_KIND } = await import("../../open-sse/config/errorConfig.js");

    // Pre-bench pool/bad so pool/good leads fallbackPool
    markComboMember("poolCombo", "pool/bad", true, false, 5, ERROR_KIND.QUOTA);
    markComboMember("poolCombo", "pool/bad", true, false, 5, ERROR_KIND.QUOTA);

    const attempts = [];
    const res = await handleComboChat({
      body: { messages: [{ role: "user", content: "hi" }] },
      models: ["primary/down"],
      fallbackPool: ["pool/bad", "pool/good", "", null],
      resolveSmartChoice: null,
      comboStrategy: "fallback",
      smartPolicy: "smart",
      shuffle: false,
      comboName: "poolCombo",
      log: noopLog,
      handleSingleModel: async (_body, model) => {
        attempts.push(model);
        return model === "pool/good" ? okJson() : errJson(500, "down");
      },
    });
    expect(res.status).toBe(200);
    expect(attempts).toEqual(["primary/down", "pool/good"]);

    // Restore primary -> primary answers directly without hitting fallbackPool
    await clearComboMemberHealth("poolCombo", ["primary/down"]);
    const attempts2 = [];
    const res2 = await handleComboChat({
      body: { messages: [{ role: "user", content: "hi" }] },
      models: ["primary/down"],
      fallbackPool: ["pool/good"],
      resolveSmartChoice: null,
      comboStrategy: "fallback",
      smartPolicy: "smart",
      shuffle: false,
      comboName: "poolCombo",
      log: noopLog,
      handleSingleModel: async (_body, model) => {
        attempts2.push(model);
        return okJson();
      },
    });
    expect(res2.status).toBe(200);
    expect(attempts2).toEqual(["primary/down"]);
  });

  it("records bench/restore audit events within 30 days and supports POST /api/combos/[id]/health/restore", async () => {
    const repo = await import("@/lib/db/repos/combosRepo.js");
    const { markComboMember, getComboHealthMap } = await import("../../open-sse/services/combo.js");
    const { ERROR_KIND } = await import("../../open-sse/config/errorConfig.js");
    const { listComboHealthEvents } = await import("@/lib/jevLogs.js");
    const { getAdapter } = await import("@/lib/db/driver.js");
    const { POST } = await import("../../src/app/api/combos/[id]/health/restore/route.js");

    const combo = await repo.createCombo({ name: "restoreCombo", models: ["p1/a", "p2/b"] });
    markComboMember("restoreCombo", "p1/a", true, false, 5, ERROR_KIND.QUOTA, "429 quota");
    markComboMember("restoreCombo", "p1/a", true, false, 5, ERROR_KIND.QUOTA, "429 quota");
    expect((await getComboHealthMap()).restoreCombo?.["p1/a"]?.blocked).toBe(true);

    // Wait a tick for fire-and-forget recordBreakerEvent
    await new Promise((r) => setTimeout(r, 30));

    // Insert an old (>30d) event to verify 30-day cutoff
    const a = await getAdapter();
    a.run(
      `INSERT INTO jevBreakerEvents(at, kind, failStreak, reason, until) VALUES(?, ?, ?, ?, ?)`,
      [new Date(Date.now() - 40 * 86400000).toISOString(), "bench", 2, "restoreCombo: p1/a (old)", null],
    );

    const badReq = new Request("http://localhost/api/combos/1/health/restore", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({}),
    });
    expect((await POST(badReq, { params: Promise.resolve({ id: combo.id }) })).status).toBe(400);

    const missingReq = new Request("http://localhost/api/combos/nope/health/restore", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ model: "p1/a" }),
    });
    expect((await POST(missingReq, { params: Promise.resolve({ id: "nonexistent" }) })).status).toBe(404);

    const okReq = new Request(`http://localhost/api/combos/${combo.id}/health/restore`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ model: "p1/a" }),
    });
    const okRes = await POST(okReq, { params: Promise.resolve({ id: combo.id }) });
    expect(okRes.status).toBe(200);
    const payload = await okRes.json();
    expect(payload.success).toBe(true);
    expect(payload.health?.restoreCombo?.["p1/a"]?.blocked).toBe(false);
    expect(payload.health?.restoreCombo?.["p1/a"]?.benchUntil).toBeNull();

    await new Promise((r) => setTimeout(r, 30));
    const events = await listComboHealthEvents({ days: 30, limit: 50 });
    expect(events.some((e) => e.kind === "bench" && e.reason === "restoreCombo: p1/a (quota)")).toBe(true);
    expect(events.some((e) => e.kind === "restore" && e.reason === "restoreCombo: p1/a")).toBe(true);
    expect(events.some((e) => (e.reason || "").includes("(old)"))).toBe(false);
  });
});

describe("immediate demotion after a single failure (all combo strategies)", () => {
  it("demoteFailedToBack moves a failed member last and a later success restores order", async () => {
    const { markComboMember, demoteFailedToBack } = await import("../../open-sse/services/combo.js");
    const { ERROR_KIND } = await import("../../open-sse/config/errorConfig.js");
    const c = `demote-${Math.random()}`;
    markComboMember(c, "p/bad", true, false, 5, ERROR_KIND.TRANSIENT, "500 boom");
    expect(demoteFailedToBack(["p/bad", "p/good", "p/other"], c)).toEqual(["p/good", "p/other", "p/bad"]);
    // Forced lane pin (keepHead) stays first.
    expect(demoteFailedToBack(["p/bad", "p/good"], c, "p/bad")).toEqual(["p/bad", "p/good"]);
    // A success clears the failure mark → original order allowed again.
    markComboMember(c, "p/bad", false, false, 5);
    expect(demoteFailedToBack(["p/bad", "p/good"], c)).toEqual(["p/bad", "p/good"]);
  });

  it("round-robin combo puts a failed member at the bottom of the next turn order", async () => {
    const repo = await import("@/lib/db/repos/combosRepo.js");
    const { markComboMember, demoteFailedToBack, getRotatedModels } = await import("../../open-sse/services/combo.js");
    const { ERROR_KIND } = await import("../../open-sse/config/errorConfig.js");
    const c = `rr-demote-${Math.random()}`;
    await repo.createCombo({ name: c, models: ["p/bad", "p/good"] });
    const rotated = getRotatedModels(["p/bad", "p/good"], c, "round-robin", 10);
    markComboMember(c, "p/bad", true, false, 5, ERROR_KIND.TRANSIENT, "timeout");
    expect(demoteFailedToBack(rotated, c)).toEqual(["p/good", "p/bad"]);
  });
});
