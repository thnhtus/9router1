import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { it, expect, beforeEach, afterEach, vi } from "vitest";

let tempDir;
let repo;
let comboMod;

beforeEach(async () => {
  tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "9router-thinking-unsup-"));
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
const silentLog = { info: () => {}, warn: () => {}, debug: () => {}, error: () => {} };

it("strips thinking fields for an unsupported member, returns 200, logs canonical message, no penalty", async () => {
  const name = "unsupported-member";
  await repo.createCombo({
    name,
    models: ["openai/gpt-3.5-turbo"],
    thinking: { "openai/gpt-3.5-turbo": "high" },
  });
  const seen = [];
  const handleSingleModel = vi.fn(async (b, m) => { seen.push({ m, body: b }); return ok(); });
  const debugSpy = vi.spyOn(console, "debug").mockImplementation(() => {});
  let res;
  const debugCalls = [];
  try {
    res = await comboMod.handleComboChat({
      body: { messages: [{ role: "user", content: "hi" }], reasoning_effort: "high", thinking: { type: "enabled" } },
      models: ["openai/gpt-3.5-turbo"],
      handleSingleModel,
      log: silentLog,
      comboName: name,
      comboStrategy: "fallback",
    });
    debugCalls.push(...debugSpy.mock.calls);
  } finally {
    debugSpy.mockRestore();
  }
  expect(res.status).toBe(200);
  expect(seen.length).toBe(1);
  const body = seen[0].body;
  expect(body.reasoning_effort).toBeUndefined();
  expect(body.thinking).toBeUndefined();
  expect(body.enable_thinking).toBeUndefined();
  expect(debugCalls.some((c) => String(c[0]).includes("Member openai/gpt-3.5-turbo has no thinking support; thinking stripped"))).toBe(true);

  const health = comboMod.getComboMemberHealth(name, "openai/gpt-3.5-turbo");
  expect(health.failStreak).toBe(0);
  expect(health.benched).toBe(false);
});
