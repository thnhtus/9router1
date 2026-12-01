// readKeyUsage reads usageHistory through the DB adapter. Previously this was a
// scratch test against a hand-made /tmp/devcopy copy that only exists on one
// machine; now it builds its own temp DB so it runs anywhere.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";

let tempDir;
const originalDataDir = process.env.DATA_DIR;

function seedDb(dir) {
  fs.mkdirSync(path.join(dir, "db"), { recursive: true });
  const db = new DatabaseSync(path.join(dir, "db", "data.sqlite"));
  db.exec(`CREATE TABLE usageHistory (
    id INTEGER PRIMARY KEY AUTOINCREMENT, timestamp TEXT NOT NULL, provider TEXT, model TEXT,
    connectionId TEXT, combo TEXT, apiKey TEXT, endpoint TEXT, promptTokens INTEGER DEFAULT 0,
    completionTokens INTEGER DEFAULT 0, cost REAL DEFAULT 0, status TEXT, tokens TEXT, meta TEXT)`);
  const ins = db.prepare(
    `INSERT INTO usageHistory(timestamp, apiKey, promptTokens, completionTokens, cost) VALUES (?, ?, ?, ?, ?)`
  );
  ins.run("2026-11-23T10:00:00.000Z", "sk-smoke", 100, 40, 0.01);
  ins.run("2026-11-24T10:00:00.000Z", "sk-smoke", 200, 60, 0.02);
  ins.run("2026-11-22T10:00:00.000Z", "sk-smoke", 999, 999, 9.99); // before the window
  ins.run("2026-11-24T10:00:00.000Z", "sk-other", 500, 500, 5.0);
  db.close();
}

async function loadEngine() {
  delete global._dbAdapter;
  vi.resetModules();
  return import("../../src/sse/services/keyLimits.js");
}

beforeEach(() => {
  tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "9router-readusage-"));
  process.env.DATA_DIR = tempDir;
});

afterEach(() => {
  try { global._dbAdapter?.instance?.close?.(); } catch {}
  delete global._dbAdapter;
  if (tempDir) fs.rmSync(tempDir, { recursive: true, force: true });
  if (originalDataDir === undefined) delete process.env.DATA_DIR;
  else process.env.DATA_DIR = originalDataDir;
});

describe("readKeyUsage against a real sqlite DB", () => {
  it("sums only the rows of that key inside the window", async () => {
    seedDb(tempDir);
    const { readKeyUsage } = await loadEngine();
    const u = await readKeyUsage("sk-smoke", "2026-11-23T00:00:00.000Z");
    expect(u).toEqual({ requests: 2, tokens: 400, cost: expect.closeTo(0.03, 6) });
  });

  it("returns zeros for a key with no usage in the window", async () => {
    seedDb(tempDir);
    const { readKeyUsage } = await loadEngine();
    expect(await readKeyUsage("sk-unknown", "2026-11-23T00:00:00.000Z")).toEqual({ requests: 0, tokens: 0, cost: 0 });
  });
});
