import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import Database from "better-sqlite3";
import m023 from "../../src/lib/db/migrations/023-storage-archives.js";

let tmpDir;
let sqliteDb;

function createAdapter(db) {
  return {
    all: (sql, params = []) => db.prepare(sql).all(...params),
    get: (sql, params = []) => db.prepare(sql).get(...params),
    run: (sql, params = []) => db.prepare(sql).run(...params),
    exec: (sql) => db.exec(sql),
    transaction: (fn) => db.transaction(fn)(),
  };
}

vi.mock("../../src/lib/db/driver.js", () => ({
  getAdapter: async () => createAdapter(sqliteDb),
}));

beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "9r-arch-"));
  sqliteDb = new Database(path.join(tmpDir, "test.sqlite"));
  sqliteDb.exec(`
    CREATE TABLE _meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    CREATE TABLE requestDetails (
      id TEXT PRIMARY KEY, timestamp TEXT NOT NULL, provider TEXT, model TEXT,
      connectionId TEXT, status TEXT, data TEXT NOT NULL
    );
    CREATE TABLE modelAgentRuns (
      id TEXT PRIMARY KEY, model TEXT NOT NULL, prompt TEXT NOT NULL, status TEXT NOT NULL,
      output TEXT, tokensTotal INTEGER DEFAULT 0, requests TEXT NOT NULL DEFAULT '[]',
      error TEXT, source TEXT NOT NULL DEFAULT 'agent', routeModel TEXT, endpoint TEXT,
      delegationStatus TEXT, delegationSummary TEXT, riskMeta TEXT, startedAt TEXT,
      endedAt TEXT, createdAt TEXT NOT NULL, updatedAt TEXT NOT NULL
    );
    CREATE TABLE jevLogs (
      id INTEGER PRIMARY KEY AUTOINCREMENT, createdAt TEXT NOT NULL, comboName TEXT,
      routerModel TEXT, choice TEXT, confidence REAL, latencyMs INTEGER,
      status INTEGER, error TEXT, request TEXT, response TEXT
    );
  `);
  m023.up(sqliteDb);
  process.env.SUPABASE_ARCHIVE_ENABLED = "true";
  process.env.JEV_SUPABASE_URL = "https://example.supabase.co";
  process.env.JEV_SUPABASE_SECRET_KEY = "secret";
});

afterEach(() => {
  sqliteDb.close();
  fs.rmSync(tmpDir, { recursive: true, force: true });
  delete process.env.SUPABASE_ARCHIVE_ENABLED;
  delete process.env.JEV_SUPABASE_URL;
  delete process.env.JEV_SUPABASE_SECRET_KEY;
  vi.restoreAllMocks();
});

describe("archiveWorker (spec 052)", () => {
  it("compresses JSONL with high ratio and restores identically", async () => {
    const { compressRowsToJsonlGz, decompressJsonlGz } = await import("../../src/lib/db/storage/archiveWorker.js");
    const rows = Array.from({ length: 50 }, (_, i) => ({
      id: `req-${i}`,
      timestamp: "2026-12-01T00:00:00.000Z",
      data: JSON.stringify({ prompt: "repeated context ".repeat(40), idx: i }),
    }));
    const comp = compressRowsToJsonlGz(rows);
    expect(comp.compressionRatio).toBeGreaterThan(0.75);
    const restored = decompressJsonlGz(comp.gzBuf);
    expect(restored).toEqual(rows);
  });

  it("uploads, verifies, records manifest, and deletes local rows only on success", async () => {
    const { archiveEntity, restoreArchive } = await import("../../src/lib/db/storage/archiveWorker.js");
    const { listArchives } = await import("../../src/lib/db/storage/archiveManifest.js");

    const oldTs = "2026-12-01T10:00:00.000Z";
    const freshTs = new Date().toISOString();
    sqliteDb
      .prepare(`INSERT INTO requestDetails VALUES (?, ?, ?, ?, ?, ?, ?)`)
      .run("old-1", oldTs, "openai", "gpt-4", "c1", "200", JSON.stringify({ payload: "abc".repeat(50) }));
    sqliteDb
      .prepare(`INSERT INTO requestDetails VALUES (?, ?, ?, ?, ?, ?, ?)`)
      .run("fresh-1", freshTs, "openai", "gpt-4", "c1", "200", JSON.stringify({ payload: "new" }));

    const stored = new Map();
    const uploadObject = vi.fn(async (_bucket, p, buf) => {
      stored.set(p, Buffer.from(buf));
      return { ok: true, bytes: buf.byteLength };
    });
    const headObject = vi.fn(async (_bucket, p) => ({ exists: true, size: stored.get(p)?.byteLength || 0 }));
    const downloadObject = vi.fn(async (_bucket, p) => stored.get(p) || null);

    const res = await archiveEntity("requestDetails", {
      uploadObject,
      headObject,
      afterDays: 7,
    });
    expect(res.ok).toBe(true);
    expect(res.archivedRows).toBe(1);

    // Only old row deleted; fresh row kept
    const remaining = sqliteDb.prepare(`SELECT id FROM requestDetails`).all().map((r) => r.id);
    expect(remaining).toEqual(["fresh-1"]);

    const manifest = await listArchives({ bucket: "archives" });
    expect(manifest).toHaveLength(1);
    expect(manifest[0].localPruned).toBe(true);

    const restored = await restoreArchive(manifest[0].objectPath, { downloadObject });
    expect(restored.rowCount).toBe(1);
    expect(restored.rows[0].id).toBe("old-1");
  });

  it("never deletes local SQLite rows when upload fails", async () => {
    const { archiveEntity } = await import("../../src/lib/db/storage/archiveWorker.js");
    sqliteDb
      .prepare(`INSERT INTO requestDetails VALUES (?, ?, ?, ?, ?, ?, ?)`)
      .run("old-fail", "2026-12-01T10:00:00.000Z", "openai", "gpt-4", "c1", "200", "{}");

    const uploadObject = vi.fn(async () => {
      throw new Error("network down");
    });

    const res = await archiveEntity("requestDetails", { uploadObject, afterDays: 7 });
    expect(res.ok).toBe(false);
    expect(res.error).toMatch(/network down/);
    expect(sqliteDb.prepare(`SELECT COUNT(*) AS c FROM requestDetails`).get().c).toBe(1);
  });

  it("preserves active/queued modelAgentRuns and only archives completed runs", async () => {
    const { archiveEntity } = await import("../../src/lib/db/storage/archiveWorker.js");
    const oldTs = "2026-12-01T00:00:00.000Z";
    const ins = sqliteDb.prepare(
      `INSERT INTO modelAgentRuns(id, model, prompt, status, createdAt, updatedAt) VALUES (?, ?, ?, ?, ?, ?)`
    );
    ins.run("run-done", "m1", "p", "succeeded", oldTs, oldTs);
    ins.run("run-live", "m1", "p", "running", oldTs, oldTs);
    ins.run("run-queued", "m1", "p", "queued", oldTs, oldTs);

    const uploadObject = vi.fn(async (_b, _p, buf) => ({ ok: true, bytes: buf.byteLength }));
    const res = await archiveEntity("modelAgentRuns", { uploadObject, verifyHead: false, afterDays: 7 });
    expect(res.ok).toBe(true);
    expect(res.archivedRows).toBe(1);

    const remaining = sqliteDb.prepare(`SELECT id FROM modelAgentRuns ORDER BY id`).all().map((r) => r.id);
    expect(remaining).toEqual(["run-live", "run-queued"]);
  });

  it("prunes oldest archives FIFO when soft cap would be exceeded", async () => {
    const { enforceArchiveQuota } = await import("../../src/lib/db/storage/archiveWorker.js");
    const { recordArchive, listArchives } = await import("../../src/lib/db/storage/archiveManifest.js");

    await recordArchive({
      bucket: "archives",
      objectPath: "requestDetails/old1.jsonl.gz",
      entity: "requestDetails",
      rowCount: 1,
      rawBytes: 1000,
      gzBytes: 600,
      sha256: "aaa",
      createdAt: "2026-11-01T00:00:00.000Z",
    });
    await recordArchive({
      bucket: "archives",
      objectPath: "requestDetails/old2.jsonl.gz",
      entity: "requestDetails",
      rowCount: 1,
      rawBytes: 1000,
      gzBytes: 400,
      sha256: "bbb",
      createdAt: "2026-11-02T00:00:00.000Z",
    });

    const deleteObjects = vi.fn(async () => ({ ok: true }));
    const quota = await enforceArchiveQuota(
      500,
      { softBytes: 950, hardBytes: 1200 },
      { deleteObjects }
    );
    expect(quota.prunedCount).toBe(1);
    expect(quota.withinHardCap).toBe(true);
    expect(deleteObjects).toHaveBeenCalledWith("archives", ["requestDetails/old1.jsonl.gz"]);
    const left = await listArchives({ bucket: "archives" });
    expect(left.map((x) => x.objectPath)).toEqual(["requestDetails/old2.jsonl.gz"]);
  });
});
