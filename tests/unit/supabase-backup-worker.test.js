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
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "9r-bkp-"));
  sqliteDb = new Database(path.join(tmpDir, "test.sqlite"));
  sqliteDb.exec(`CREATE TABLE _meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);`);
  m023.up(sqliteDb);
  process.env.SUPABASE_BACKUP_ENABLED = "true";
  process.env.JEV_SUPABASE_URL = "https://example.supabase.co";
  process.env.JEV_SUPABASE_SECRET_KEY = "secret";
});

afterEach(() => {
  sqliteDb.close();
  fs.rmSync(tmpDir, { recursive: true, force: true });
  delete process.env.SUPABASE_BACKUP_ENABLED;
  delete process.env.SUPABASE_BACKUP_ENC_KEY;
  delete process.env.JEV_SUPABASE_URL;
  delete process.env.JEV_SUPABASE_SECRET_KEY;
  vi.restoreAllMocks();
});

const SAMPLE_EXPORT = {
  settings: {
    theme: "dark",
    password: "super-secret-password",
    oidcClientSecret: "oidc-secret",
    mitmSudoEncrypted: "enc-sudo",
  },
  providerConnections: [
    { id: "c1", provider: "openai", apiKey: "sk-live-12345", accessToken: "tok-xyz", name: "Primary" },
  ],
  apiKeys: [{ id: "k1", key: "9r-secret-key", name: "Default" }],
  combos: [{ id: "cb1", name: "fast", models: ["openai/gpt-4o-mini"] }],
};

describe("backupWorker (spec 052)", () => {
  it("encrypts/decrypts backup buffer round-trip with AES-256-GCM", async () => {
    const { encryptBuffer, decryptBuffer } = await import("../../src/lib/db/storage/backupWorker.js");
    const plain = Buffer.from(JSON.stringify(SAMPLE_EXPORT), "utf8");
    const enc = encryptBuffer(plain, "my-passphrase");
    expect(enc.equals(plain)).toBe(false);
    const dec = decryptBuffer(enc, "my-passphrase");
    expect(dec.toString("utf8")).toBe(plain.toString("utf8"));
  });

  it("redacts secrets and sets redacted=true when SUPABASE_BACKUP_ENC_KEY is unset", async () => {
    const { runBackupJob, restoreBackup } = await import("../../src/lib/db/storage/backupWorker.js");
    const stored = new Map();
    const uploadObject = vi.fn(async (_b, p, buf) => {
      stored.set(p, Buffer.from(buf));
      return { ok: true, bytes: buf.byteLength };
    });
    const downloadObject = vi.fn(async (_b, p) => stored.get(p) || null);

    const res = await runBackupJob({
      exportDb: async () => SAMPLE_EXPORT,
      uploadObject,
      deleteObjects: vi.fn(async () => ({ ok: true })),
    });

    expect(res.ok).toBe(true);
    expect(res.encrypted).toBe(false);
    expect(res.redacted).toBe(true);
    expect(res.objectPath.endsWith(".json.gz")).toBe(true);

    const restored = await restoreBackup(res.objectPath, { downloadObject });
    expect(restored.redacted).toBe(true);
    expect(restored.settings.password).toBe("[REDACTED]");
    expect(restored.settings.oidcClientSecret).toBe("[REDACTED]");
    expect(restored.settings.mitmSudoEncrypted).toBe("[REDACTED]");
    expect(restored.providerConnections[0].apiKey).toBe("[REDACTED]");
    expect(restored.providerConnections[0].accessToken).toBe("[REDACTED]");
    expect(restored.apiKeys[0].key).toBe("[REDACTED]");
    expect(restored.combos[0].name).toBe("fast");
  });

  it("encrypts full payload when SUPABASE_BACKUP_ENC_KEY is set and restores cleanly", async () => {
    process.env.SUPABASE_BACKUP_ENC_KEY = "strong-enc-key";
    const { runBackupJob, restoreBackup } = await import("../../src/lib/db/storage/backupWorker.js");
    const stored = new Map();
    const uploadObject = vi.fn(async (_b, p, buf) => {
      stored.set(p, Buffer.from(buf));
      return { ok: true, bytes: buf.byteLength };
    });
    const downloadObject = vi.fn(async (_b, p) => stored.get(p) || null);

    const res = await runBackupJob({
      exportDb: async () => SAMPLE_EXPORT,
      uploadObject,
      deleteObjects: vi.fn(async () => ({ ok: true })),
    });

    expect(res.ok).toBe(true);
    expect(res.encrypted).toBe(true);
    expect(res.redacted).toBe(false);
    expect(res.objectPath.endsWith(".json.gz.enc")).toBe(true);

    const restored = await restoreBackup(res.objectPath, { downloadObject });
    expect(restored.settings.password).toBe("super-secret-password");
    expect(restored.providerConnections[0].apiKey).toBe("sk-live-12345");
  });

  it("importDb blocks redacted backup payloads", async () => {
    const { importDb } = await import("../../src/lib/db/index.js");
    await expect(importDb({ redacted: true, settings: {} })).rejects.toThrow(/redacted/i);
  });

  it("retains only latest N backups", async () => {
    const { pruneOldBackups } = await import("../../src/lib/db/storage/backupWorker.js");
    const { recordArchive, listArchives } = await import("../../src/lib/db/storage/archiveManifest.js");

    for (let i = 1; i <= 5; i++) {
      await recordArchive({
        bucket: "backups",
        objectPath: `2026/12/0${i}/data.json.gz`,
        entity: "db_backup",
        rowCount: 1,
        rawBytes: 500,
        gzBytes: 200,
        sha256: `sha-${i}`,
        createdAt: `2026-12-0${i}T00:00:00.000Z`,
      });
    }

    const deleteObjects = vi.fn(async () => ({ ok: true }));
    const res = await pruneOldBackups(2, { deleteObjects });
    expect(res.pruned).toBe(3);

    const left = await listArchives({ bucket: "backups", entity: "db_backup" });
    expect(left).toHaveLength(2);
    expect(left.map((x) => x.objectPath)).toEqual([
      "2026/12/05/data.json.gz",
      "2026/12/04/data.json.gz",
    ]);
  });
});
