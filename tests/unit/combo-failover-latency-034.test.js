import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

let tempDir;
beforeEach(async () => {
  tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "9router-failover-034-"));
  process.env.DATA_DIR = tempDir;
  delete global._dbAdapter;
  vi.resetModules();
  const { __resetGlobalComboMemberState } = await import("../../open-sse/services/combo.js");
  __resetGlobalComboMemberState();
});
afterEach(() => {
  try { global._dbAdapter?.instance?.close?.(); } catch {}
  delete global._dbAdapter;
  vi.resetModules();
  fs.rmSync(tempDir, { recursive: true, force: true });
});

const log = { info: () => {}, warn: () => {}, debug: () => {} };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function okJson(content) {
  const body = { choices: [{ message: { role: "assistant", content }, finish_reason: "stop" }] };
  return new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
}

async function bench(combo, model) {
  const { markComboMember } = await import("../../open-sse/services/combo.js");
  await markComboMember(combo, model, true, false, 5, "TRANSIENT", "boom");
  await markComboMember(combo, model, true, false, 5, "TRANSIENT", "boom");
}

describe("034 combo failover latency", () => {
  it("exposes short-lived member health (benched flag) without extra storage", async () => {
    const { getComboMemberHealth, markComboMember } = await import("../../open-sse/services/combo.js");
    const combo = "health-034";
    await markComboMember(combo, "p/a", true, false, 5, "TRANSIENT", "boom");
    await markComboMember(combo, "p/a", true, false, 5, "TRANSIENT", "boom");
    const health = getComboMemberHealth(combo, "p/a");
    expect(health.known).toBe(true);
    expect(health.benched).toBe(true);
    expect(health.lastErrorAt).toBeTruthy();
    await markComboMember(combo, "p/a", false, false, 5);
    expect(getComboMemberHealth(combo, "p/a").benched).toBe(false);
  });

  it("skipBenched drops benched members from the first pass while healthy ones exist", async () => {
    const { handleComboChat } = await import("../../open-sse/services/combo.js");
    const combo = "skip-034";
    await bench(combo, "p/a");
    const calls = [];
    const res = await handleComboChat({
      body: { messages: [{ role: "user", content: "hi" }] },
      models: ["p/a", "p/b"],
      handleSingleModel: async (_b, m) => { calls.push(m); return okJson("ok"); },
      log,
      comboName: combo,
      comboStrategy: "fallback",
      skipBenched: true,
    });
    expect(res.ok).toBe(true);
    expect(calls).toEqual(["p/b"]);
  });

  it("keeps benched members as fallback when every member is benched", async () => {
    const { handleComboChat } = await import("../../open-sse/services/combo.js");
    const combo = "skip-all-034";
    await bench(combo, "p/a");
    await bench(combo, "p/b");
    const calls = [];
    const res = await handleComboChat({
      body: { messages: [{ role: "user", content: "hi" }] },
      models: ["p/a", "p/b"],
      handleSingleModel: async (_b, m) => { calls.push(m); return okJson("ok"); },
      log,
      comboName: combo,
      comboStrategy: "fallback",
      skipBenched: true,
    });
    expect(res.ok).toBe(true);
    expect(calls.length).toBe(1);
  });

  it("parallel probing races only the leading candidates and uses the first success", async () => {
    const { handleComboChat } = await import("../../open-sse/services/combo.js");
    const combo = "probe-034";
    const models = Array.from({ length: 21 }, (_, i) => `p/m${i}`);
    const calls = [];
    const t0 = Date.now();
    const res = await handleComboChat({
      body: { messages: [{ role: "user", content: "hi" }] },
      models,
      handleSingleModel: async (_b, m) => {
        calls.push(m);
        const delay = m === "p/m0" ? 150 : m === "p/m1" ? 150 : 30;
        await sleep(delay);
        return okJson(`ANSWER-${m}`);
      },
      log,
      comboName: combo,
      comboStrategy: "fallback",
      probeThreshold: 20,
      probeMaxParallel: 3,
    });
    const text = await res.text();
    expect(res.ok).toBe(true);
    expect(text).toContain("p/m2");
    expect(calls.length).toBeLessThanOrEqual(3);
    // 3 probes in parallel win in ~30ms instead of paying 150 + 150 sequentially.
    expect(Date.now() - t0).toBeLessThan(300);
  });

  it("still starts the hedge when the leader fails before the hedge delay", async () => {
    const { handleComboChat } = await import("../../open-sse/services/combo.js");
    const combo = "hedge-fast-fail-034";
    const calls = [];
    const res = await handleComboChat({
      body: { messages: [{ role: "user", content: "hi" }] },
      models: ["p/bad", "p/good"],
      handleSingleModel: async (_b, m) => {
        calls.push(m);
        if (m === "p/bad") return new Response(JSON.stringify({ error: { message: "nope" } }), { status: 503, headers: { "content-type": "application/json" } });
        await sleep(30);
        return okJson("hedge answer");
      },
      log,
      comboName: combo,
      comboStrategy: "fallback",
      hedgeDelayMs: 20,
    });
    expect(res.ok).toBe(true);
    expect(calls).toEqual(["p/bad", "p/good"]);
    expect(await res.text()).toContain("hedge answer");
  });

  it("bounds hedging by maxInFlight (leader + at most maxInFlight-1 hedges)", async () => {
    const { handleComboChat } = await import("../../open-sse/services/combo.js");
    const combo = "hedge-034";
    const started = [];
    const res = await handleComboChat({
      body: { messages: [{ role: "user", content: "hi" }] },
      models: ["p/m0", "p/m1", "p/m2", "p/m3"],
      handleSingleModel: async (_b, m) => {
        started.push(m);
        await sleep(m === "p/m3" ? 5 : 200);
        return okJson(`ANSWER-${m}`);
      },
      log,
      comboName: combo,
      comboStrategy: "fallback",
      hedgeDelayMs: 10,
      maxInFlight: 3,
    });
    const text = await res.text();
    expect(res.ok).toBe(true);
    expect(started.length).toBe(3);
    expect(started).not.toContain("p/m3");
    expect(text).toContain("ANSWER-");
  });
});
