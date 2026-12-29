import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { it, expect, beforeEach, afterEach, vi } from "vitest";

let tempDir;
let repo;
let comboMod;

beforeEach(async () => {
  tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "9router-thinking-"));
  process.env.DATA_DIR = tempDir;
  delete global._dbAdapter;
  vi.resetModules();
  repo = await import("../../src/lib/db/repos/combosRepo.js");
  comboMod = await import("../../open-sse/services/combo.js");
});

afterEach(() => {
  try { global._dbAdapter?.instance?.close?.(); } catch {}
  delete global._dbAdapter;
  fs.rmSync(tempDir, { recursive: true, force: true });
});

const ok = () => new Response(JSON.stringify({ choices: [{ message: { content: "ok" } }] }), { status: 200, headers: { "content-type": "application/json" } });
const fail = () => new Response(JSON.stringify({ error: { message: "boom" } }), { status: 500, headers: { "content-type": "application/json" } });
const silentLog = { info: () => {}, warn: () => {}, debug: () => {}, error: () => {} };

it("injects each member's own per-member thinking level", async () => {
  const name = "cost-mix";
  await repo.createCombo({
    name,
    models: ["openai/gpt-5", "anthropic/claude-sonnet-4.5"],
    thinking: { "openai/gpt-5": "high", "anthropic/claude-sonnet-4.5": "medium" },
  });
  const seen = [];
  const handleSingleModel = vi.fn(async (b, m) => { seen.push({ m, body: b }); return ok(); });
  await comboMod.handleComboChat({
    body: { messages: [{ role: "user", content: "hi" }] },
    models: ["openai/gpt-5"],
    handleSingleModel,
    log: silentLog,
    comboName: name,
    comboStrategy: "fallback",
  });
  expect(seen[0].body.reasoning_effort).toBe("high");

  const seen2 = [];
  const handleSingleModel2 = vi.fn(async (b, m) => { seen2.push({ m, body: b }); return ok(); });
  await comboMod.handleComboChat({
    body: { messages: [{ role: "user", content: "hi" }] },
    models: ["anthropic/claude-sonnet-4.5"],
    handleSingleModel: handleSingleModel2,
    log: silentLog,
    comboName: name,
    comboStrategy: "fallback",
  });
  expect(seen2[0].body.reasoning_effort).toBe("medium");
});

it("auto/null members inherit request-level reasoning", async () => {
  const name = "inherit-mix";
  await repo.createCombo({
    name,
    models: ["openai/gpt-5"],
    thinking: { "openai/gpt-5": "auto" },
  });
  const seen = [];
  const handleSingleModel = vi.fn(async (b, m) => { seen.push({ m, body: b }); return ok(); });
  const reqBody = { messages: [{ role: "user", content: "hi" }], reasoning_effort: "low" };
  await comboMod.handleComboChat({
    body: reqBody,
    models: ["openai/gpt-5"],
    handleSingleModel,
    log: silentLog,
    comboName: name,
    comboStrategy: "fallback",
  });
  expect(seen[0].body.reasoning_effort).toBe("low");
});

it("specific per-member level wins over request-level enable_thinking:false", async () => {
  const name = "override-disabled";
  await repo.createCombo({
    name,
    models: ["openai/gpt-5"],
    thinking: { "openai/gpt-5": "high" },
  });
  const seen = [];
  const handleSingleModel = vi.fn(async (b) => { seen.push(b); return ok(); });
  await comboMod.handleComboChat({
    body: { messages: [{ role: "user", content: "hi" }], enable_thinking: false },
    models: ["openai/gpt-5"],
    handleSingleModel,
    log: silentLog,
    comboName: name,
    comboStrategy: "fallback",
  });
  expect(seen[0].reasoning_effort).toBe("high");
  expect(seen[0].enable_thinking).toBeUndefined();
  expect(seen[0].thinking).toBeUndefined();
});

it("failover rotates to backup member and uses the backup member's own thinking level (not the failed member's)", async () => {
  const name = "failover-mix";
  await repo.createCombo({
    name,
    models: ["openai/gpt-5", "anthropic/claude-sonnet-4.5"],
    thinking: { "openai/gpt-5": "high", "anthropic/claude-sonnet-4.5": "medium" },
  });
  const seen = [];
  let call = 0;
  const handleSingleModel = vi.fn(async (b, m) => {
    seen.push({ m, body: b });
    call++;
    return call === 1 ? fail() : ok();
  });
  await comboMod.handleComboChat({
    body: { messages: [{ role: "user", content: "hi" }] },
    models: ["openai/gpt-5", "anthropic/claude-sonnet-4.5"],
    handleSingleModel,
    log: silentLog,
    comboName: name,
    comboStrategy: "fallback",
  });
  expect(seen.length).toBe(2);
  expect(seen[0].body.reasoning_effort).toBe("high");
  expect(seen[1].body.reasoning_effort).toBe("medium");
  expect(await repo.getComboByName(name)).toMatchObject({ thinking: { "openai/gpt-5": "high", "anthropic/claude-sonnet-4.5": "medium" } });
});

it("failover to an unsupported backup strips thinking fields and logs canonical message", async () => {
  const name = "failover-unsupported";
  await repo.createCombo({
    name,
    models: ["openai/gpt-5", "openai/gpt-3.5-turbo"],
    thinking: { "openai/gpt-5": "high", "openai/gpt-3.5-turbo": "high" },
  });
  const seen = [];
  let call = 0;
  const handleSingleModel = vi.fn(async (b, m) => {
    seen.push({ m, body: b });
    call++;
    return call === 1 ? fail() : ok();
  });
  const debugSpy = vi.spyOn(console, "debug").mockImplementation(() => {});
  const debugCalls = [];
  try {
    await comboMod.handleComboChat({
      body: { messages: [{ role: "user", content: "hi" }], reasoning_effort: "low" },
      models: ["openai/gpt-5", "openai/gpt-3.5-turbo"],
      handleSingleModel,
      log: silentLog,
      comboName: name,
      comboStrategy: "fallback",
    });
    debugCalls.push(...debugSpy.mock.calls);
  } finally {
    debugSpy.mockRestore();
  }
  expect(seen.length).toBe(2);
  const backup = seen[1].body;
  expect(backup.reasoning_effort).toBeUndefined();
  expect(backup.thinking).toBeUndefined();
  expect(debugCalls.some((c) => String(c[0]).includes("has no thinking support; thinking stripped"))).toBe(true);
});

it("shared wrapper applies per-member thinking in fusion/orchestrate/plan-execute entry points", async () => {
  const name = "multi-entry";
  await repo.createCombo({
    name,
    models: ["openai/gpt-5", "anthropic/claude-sonnet-4.5"],
    thinking: { "openai/gpt-5": "high", "anthropic/claude-sonnet-4.5": "medium" },
  });
  const seen = [];
  const handleSingleModel = vi.fn(async (b, m) => { seen.push({ m, body: b }); return ok(); });
  await comboMod.handleFusionChat({
    body: { messages: [{ role: "user", content: "Explain this detailed question" }] },
    models: ["openai/gpt-5", "anthropic/claude-sonnet-4.5"],
    handleSingleModel,
    log: silentLog,
    comboName: name,
  });
  const pGpt = seen.find((x) => x.m === "openai/gpt-5");
  const pClaude = seen.find((x) => x.m === "anthropic/claude-sonnet-4.5");
  expect(pGpt?.body.reasoning_effort).toBe("high");
  expect(pClaude?.body.reasoning_effort).toBe("medium");
});
it("records applied per-member thinking decisions in combo trace attempts", async () => {
  const name = "trace-mix";
  await repo.createCombo({
    name,
    models: ["openai/gpt-5", "openai/gpt-3.5-turbo"],
    thinking: { "openai/gpt-5": "high", "openai/gpt-3.5-turbo": "high" },
  });
  const handleSingleModel = vi.fn(async () => ok());
  await comboMod.handleComboChat({
    body: { messages: [{ role: "user", content: "hi" }] },
    models: ["openai/gpt-5"],
    handleSingleModel,
    log: silentLog,
    comboName: name,
    comboStrategy: "fallback",
  });
  const { listComboTraces } = await import("../../open-sse/services/comboTrace.js");
  const run = listComboTraces().find((r) => r.combo === name);
  expect(run).toBeTruthy();
  const t = run.attempts.find((a) => a.model === "openai/gpt-5");
  expect(t.thinking).toMatchObject({ model: "openai/gpt-5", level: "high", source: "per-member" });
});

it("nested combo seat gets outer level as request-level intent, inner members keep their own config", async () => {
  await repo.createCombo({ name: "inner-combo", models: ["openai/gpt-5"], thinking: { "openai/gpt-5": "low" } });
  await repo.createCombo({ name: "outer-combo", models: ["inner-combo"], thinking: { "inner-combo": "high" } });
  const innerSeen = [];
  const handleSingleModel = async (b, m) => {
    if (m === "inner-combo") {
      return comboMod.handleComboChat({
        body: b,
        models: ["openai/gpt-5"],
        handleSingleModel: async (ib, im) => { innerSeen.push({ ib, im }); return ok(); },
        log: silentLog,
        comboName: "inner-combo",
        comboStrategy: "fallback",
      });
    }
    return ok();
  };
  await comboMod.handleComboChat({
    body: { messages: [{ role: "user", content: "hi" }] },
    models: ["inner-combo"],
    handleSingleModel,
    log: silentLog,
    comboName: "outer-combo",
    comboStrategy: "fallback",
  });
  expect(innerSeen.length).toBe(1);
  expect(innerSeen[0].ib.reasoning_effort).toBe("low");
});
