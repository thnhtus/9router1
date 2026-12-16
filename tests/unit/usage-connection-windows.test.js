// readConnectionUsage — success-only forwarded-usage windows (spec 033 US1).
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";

const originalDataDir = process.env.DATA_DIR;
let tempDir;
let db;
let usageRepo;

const SINCE = "2026-12-16T00:00:00.000Z";
const CID = "conn-1";

async function insertRow({ ts, status, prompt = 0, completion = 0, cost = 0, meta = {} }) {
  db.run(
    `INSERT INTO usageHistory(timestamp, provider, model, combo, connectionId, apiKey, endpoint, promptTokens, completionTokens, cost, status, tokens, meta)
     VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [ts, "openai", "gpt-4o", null, CID, null, "/v1/chat/completions", prompt, completion, cost, status, "{}", JSON.stringify(meta)]
  );
}

beforeAll(async () => {
  tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "9router-uconn-"));
  process.env.DATA_DIR = tempDir;
  vi.resetModules();
  db = await import("@/lib/db/index.js");
  await db.initDb();
  const { getAdapter } = await import("@/lib/db/driver.js");
  const adapter = await getAdapter();
  // expose adapter as db.run-like
  db = adapter;
  usageRepo = await import("@/lib/db/repos/usageRepo.js");
});

afterAll(() => {
  if (tempDir) fs.rmSync(tempDir, { recursive: true, force: true });
  if (originalDataDir === undefined) delete process.env.DATA_DIR;
  else process.env.DATA_DIR = originalDataDir;
});

describe("readConnectionUsage — success-only aggregates", () => {
  it("counts only successful rows for requests/tokens/cost and excludes failed/pending", async () => {
    await insertRow({ ts: "2026-12-16T01:00:00.000Z", status: "ok", prompt: 100, completion: 20, cost: 0.5, meta: { costKnown: true } });
    await insertRow({ ts: "2026-12-16T02:00:00.000Z", status: "success", prompt: 50, completion: 10, cost: 0.2, meta: { costKnown: true } });
    await insertRow({ ts: "2026-12-16T03:00:00.000Z", status: null, prompt: 10, completion: 5, cost: 0.1, meta: { costKnown: true } });
    await insertRow({ ts: "2026-12-16T04:00:00.000Z", status: "FAILED 400" });
    await insertRow({ ts: "2026-12-16T05:00:00.000Z", status: "FAILED 403", prompt: 999, completion: 999, cost: 9 });
    await insertRow({ ts: "2026-12-16T06:00:00.000Z", status: "PENDING" });
    await insertRow({ ts: "2026-12-15T23:59:59.000Z", status: "ok", prompt: 9999, completion: 9999, cost: 99, meta: { costKnown: true } });

    const out = await usageRepo.readConnectionUsage(CID, SINCE);
    expect(out.requests).toBe(3);
    expect(out.tokens).toBe(100 + 20 + 50 + 10 + 10 + 5);
    expect(out.cost).toBeCloseTo(0.8, 5);
    expect(out.costKnown).toBe(true);
  });

  it("marks costKnown false when all successful rows have unknown pricing", async () => {
    await db.run(
      `INSERT INTO usageHistory(timestamp, provider, model, connectionId, promptTokens, completionTokens, cost, status, tokens, meta)
       VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ["2026-12-16T01:11:00.000Z", "unknown-prov", "unknown-model", "conn-unknown", 40, 8, 0, "ok", "{}", JSON.stringify({})]
    );
    const out = await usageRepo.readConnectionUsage("conn-unknown", SINCE);
    expect(out.requests).toBe(1);
    expect(out.tokens).toBe(48);
    expect(out.cost).toBe(0);
    expect(out.costKnown).toBe(false);
  });

  it("marks costKnown true for a priced-free row (ZERO_PRICING flagged known)", async () => {
    await db.run(
      `INSERT INTO usageHistory(timestamp, provider, model, connectionId, promptTokens, completionTokens, cost, status, tokens, meta)
       VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ["2026-12-16T01:12:00.000Z", "cline-free", "cline-free/x", "conn-free", 12, 3, 0, "ok", "{}", JSON.stringify({ costKnown: true })]
    );
    const out = await usageRepo.readConnectionUsage("conn-free", SINCE);
    expect(out.requests).toBe(1);
    expect(out.costKnown).toBe(true);
  });

  it("returns empty/unknown for a connection with no rows", async () => {
    const out = await usageRepo.readConnectionUsage("no-such-conn", SINCE);
    expect(out).toEqual({ requests: 0, tokens: 0, cost: 0, costKnown: false });
    expect(await usageRepo.readConnectionUsage(null, SINCE)).toEqual({ requests: 0, tokens: 0, cost: 0, costKnown: false });
  });
});

describe("saveRequestUsage — persists meta.costKnown from pricing lookup", () => {
  it("writes costKnown true for a priced/free model and false for an unknown one", async () => {
    await usageRepo.saveRequestUsage({
      timestamp: "2026-12-16T07:00:00.000Z",
      provider: "cline-free",
      model: "cline-free/x",
      connectionId: "conn-meta-1",
      tokens: { prompt_tokens: 5, completion_tokens: 1 },
    });
    await usageRepo.saveRequestUsage({
      timestamp: "2026-12-16T07:00:01.000Z",
      provider: "no-such-provider-xyz",
      model: "no-such-model-xyz",
      connectionId: "conn-meta-2",
      tokens: { prompt_tokens: 5, completion_tokens: 1 },
    });
    const r1 = await db.get(`SELECT meta FROM usageHistory WHERE connectionId = ?`, ["conn-meta-1"]);
    const r2 = await db.get(`SELECT meta FROM usageHistory WHERE connectionId = ?`, ["conn-meta-2"]);
    expect(JSON.parse(r1.meta).costKnown).toBe(true);
    expect(JSON.parse(r2.meta).costKnown).toBe(false);
  });
});
