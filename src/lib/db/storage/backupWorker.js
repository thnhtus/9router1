// Offsite DB backup worker for Supabase Storage `backups` bucket (spec 052).
// Compresses exportDb() with gzip; encrypts with AES-256-GCM when SUPABASE_BACKUP_ENC_KEY is set,
// otherwise redacts sensitive credential fields and stamps redacted=true (blocked from auto importDb()).

import crypto from "node:crypto";
import { gzipSync, gunzipSync } from "node:zlib";
import { storageEnabled, uploadObject, downloadObject, deleteObjects } from "./supabaseStorage.js";
import {
  recordArchive,
  listArchives,
  deleteArchiveRecord,
  setStorageMeta,
  getStorageMeta,
} from "./archiveManifest.js";
import { sha256Hex } from "./archiveWorker.js";

export const BACKUP_BUCKET = "backups";
export const BACKUP_META_KEY = "supabase_backup_status";
const REDACTED_SENTINEL = "[REDACTED]";

const CONNECTION_SECRET_KEY_RE = /(api_?key|token|secret|password|credential|private_?key|auth_?header|cookie)/i;
const SETTINGS_SECRET_KEYS = ["password", "oidcClientSecret", "mitmSudoEncrypted", "samlPrivateKey", "samlCert"];

function envNum(name, fallback, min = 1) {
  const raw = process.env[name];
  if (raw === undefined || raw === "") return fallback;
  const n = Number(raw);
  return Number.isFinite(n) && n >= min ? n : fallback;
}

export function getBackupConfig(overrides = {}) {
  const encKey = overrides.encKey ?? process.env.SUPABASE_BACKUP_ENC_KEY ?? "";
  return {
    enabled: process.env.SUPABASE_BACKUP_ENABLED === "true",
    keep: overrides.keep ?? envNum("SUPABASE_BACKUP_KEEP", 7, 1),
    encKey: String(encKey || "").trim(),
  };
}

export function backupEnabled() {
  return process.env.SUPABASE_BACKUP_ENABLED === "true" && storageEnabled();
}

function deriveAesKey(secret) {
  return crypto.createHash("sha256").update(String(secret), "utf8").digest();
}

/**
 * Encrypt buffer using AES-256-GCM.
 * Wire format: [12-byte IV][16-byte Auth Tag][ciphertext]
 */
export function encryptBuffer(plainBuf, secret) {
  const key = deriveAesKey(secret);
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
  const encrypted = Buffer.concat([cipher.update(plainBuf), cipher.final()]);
  const tag = cipher.getAuthTag();
  return Buffer.concat([iv, tag, encrypted]);
}

/**
 * Decrypt buffer encoded by encryptBuffer().
 */
export function decryptBuffer(encBuf, secret) {
  const buf = Buffer.isBuffer(encBuf) ? encBuf : Buffer.from(encBuf);
  if (buf.byteLength < 28) throw new Error("Encrypted backup payload is too short");
  const iv = buf.subarray(0, 12);
  const tag = buf.subarray(12, 28);
  const ciphertext = buf.subarray(28);
  const key = deriveAesKey(secret);
  const decipher = crypto.createDecipheriv("aes-256-gcm", key, iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(ciphertext), decipher.final()]);
}

function redactObjectShallow(obj) {
  if (!obj || typeof obj !== "object" || Array.isArray(obj)) return obj;
  const out = {};
  for (const [k, v] of Object.entries(obj)) {
    if (CONNECTION_SECRET_KEY_RE.test(k) && v != null && v !== "") {
      out[k] = REDACTED_SENTINEL;
    } else if (v && typeof v === "object" && !Array.isArray(v)) {
      out[k] = redactObjectShallow(v);
    } else {
      out[k] = v;
    }
  }
  return out;
}

/**
 * Redact sensitive credentials from an exportDb() payload when no encryption key is configured.
 * Sets top-level `redacted: true` so importDb() refuses to blindly overwrite live credentials.
 */
export function redactExportPayload(payload) {
  const clone = JSON.parse(JSON.stringify(payload || {}));

  if (clone.settings && typeof clone.settings === "object") {
    for (const field of SETTINGS_SECRET_KEYS) {
      if (clone.settings[field] != null && clone.settings[field] !== "") {
        clone.settings[field] = REDACTED_SENTINEL;
      }
    }
  }

  if (Array.isArray(clone.providerConnections)) {
    clone.providerConnections = clone.providerConnections.map((c) => redactObjectShallow(c));
  }

  if (Array.isArray(clone.apiKeys)) {
    clone.apiKeys = clone.apiKeys.map((k) => ({
      ...k,
      key: k?.key ? REDACTED_SENTINEL : k?.key,
    }));
  }

  clone.redacted = true;
  clone.redactedAt = new Date().toISOString();
  return clone;
}

function buildBackupPath(nowIso, encrypted) {
  const d = new Date(nowIso);
  const yyyy = String(d.getUTCFullYear());
  const mm = String(d.getUTCMonth() + 1).padStart(2, "0");
  const dd = String(d.getUTCDate()).padStart(2, "0");
  const stamp = nowIso.replace(/[:.]/g, "-");
  const ext = encrypted ? ".json.gz.enc" : ".json.gz";
  return `${yyyy}/${mm}/${dd}/data-${stamp}${ext}`;
}

/**
 * Prune old backups in `backups` bucket beyond `keep` latest entries.
 */
export async function pruneOldBackups(keep = 7, deps = {}) {
  const deleteFn = deps.deleteObjects || deleteObjects;
  const all = await listArchives({ bucket: BACKUP_BUCKET, entity: "db_backup", limit: 200 });
  if (all.length <= keep) return { pruned: 0 };
  const toDelete = all.slice(keep);
  let pruned = 0;
  for (const item of toDelete) {
    try {
      await deleteFn(BACKUP_BUCKET, [item.objectPath]);
      await deleteArchiveRecord(item.objectPath);
      pruned += 1;
    } catch {
      // fail-open
    }
  }
  return { pruned };
}

/**
 * Run a single backup snapshot. Fail-open: never throws.
 */
export async function runBackupJob(options = {}) {
  const config = getBackupConfig(options);
  const dryRun = Boolean(options.dryRun);
  if (!options.force && !dryRun && !config.enabled) {
    return { ok: true, skipped: true, reason: "disabled" };
  }
  if (!dryRun && !options.uploadObject && !storageEnabled()) {
    return { ok: false, skipped: true, reason: "storage_not_configured" };
  }

  const startedAt = new Date().toISOString();
  try {
    const exportFn = options.exportDb || (await import("../index.js")).exportDb;
    const uploadFn = options.uploadObject || uploadObject;
    const deleteFn = options.deleteObjects || deleteObjects;

    const rawPayload = await exportFn();
    const shouldEncrypt = Boolean(config.encKey);
    const prepared = shouldEncrypt ? rawPayload : redactExportPayload(rawPayload);
    const rawBuf = Buffer.from(JSON.stringify(prepared), "utf8");
    const gzBuf = gzipSync(rawBuf, { level: 6 });
    const finalBuf = shouldEncrypt ? encryptBuffer(gzBuf, config.encKey) : gzBuf;
    const sha256 = sha256Hex(finalBuf);
    const objectPath = buildBackupPath(startedAt, shouldEncrypt);

    if (dryRun) {
      return {
        ok: true,
        dryRun: true,
        objectPath,
        encrypted: shouldEncrypt,
        redacted: !shouldEncrypt,
        rawBytes: rawBuf.byteLength,
        gzBytes: finalBuf.byteLength,
        sha256,
        keep: config.keep,
      };
    }

    const up = await uploadFn(BACKUP_BUCKET, objectPath, finalBuf, {
      contentType: shouldEncrypt ? "application/octet-stream" : "application/gzip",
      upsert: true,
    });
    if (!up || up.ok !== true) {
      throw new Error("Backup upload did not return ok=true");
    }

    await recordArchive({
      bucket: BACKUP_BUCKET,
      objectPath,
      entity: "db_backup",
      rowCount: 1,
      minTs: startedAt,
      maxTs: startedAt,
      rawBytes: rawBuf.byteLength,
      gzBytes: finalBuf.byteLength,
      sha256,
      encrypted: shouldEncrypt,
      redacted: !shouldEncrypt,
      localPruned: false,
    });

    const pruneRes = await pruneOldBackups(config.keep, { deleteObjects: deleteFn });

    await setStorageMeta(BACKUP_META_KEY, {
      lastRunAt: startedAt,
      lastError: null,
      lastObjectPath: objectPath,
      lastBytes: finalBuf.byteLength,
      encrypted: shouldEncrypt,
      redacted: !shouldEncrypt,
    });

    return {
      ok: true,
      dryRun: false,
      objectPath,
      encrypted: shouldEncrypt,
      redacted: !shouldEncrypt,
      rawBytes: rawBuf.byteLength,
      gzBytes: finalBuf.byteLength,
      sha256,
      pruned: pruneRes.pruned,
    };
  } catch (err) {
    const msg = err?.message || String(err);
    if (!dryRun) {
      await setStorageMeta(BACKUP_META_KEY, {
        lastRunAt: startedAt,
        lastError: msg,
      });
    }
    return { ok: false, error: msg };
  }
}

/**
 * Download, decrypt (if .enc), and decompress a backup object.
 */
export async function restoreBackup(objectPath, options = {}) {
  const downloadFn = options.downloadObject || downloadObject;
  const encKey = options.encKey ?? process.env.SUPABASE_BACKUP_ENC_KEY ?? "";
  const raw = await downloadFn(BACKUP_BUCKET, objectPath);
  if (!raw) return null;

  const isEncrypted = objectPath.endsWith(".enc");
  let gzBuf = raw;
  if (isEncrypted) {
    if (!encKey) throw new Error("SUPABASE_BACKUP_ENC_KEY is required to decrypt this backup");
    gzBuf = decryptBuffer(raw, encKey);
  }
  const jsonStr = gunzipSync(gzBuf).toString("utf8");
  return JSON.parse(jsonStr);
}

export async function getBackupStatus() {
  const config = getBackupConfig();
  const meta = await getStorageMeta(BACKUP_META_KEY, {});
  const recent = await listArchives({ bucket: BACKUP_BUCKET, entity: "db_backup", limit: 50 }).catch(() => []);
  const totalBytes = recent.reduce((acc, r) => acc + (r.gzBytes || 0), 0);
  return {
    enabled: config.enabled,
    storageConfigured: storageEnabled(),
    encrypted: Boolean(config.encKey),
    keep: config.keep,
    backupCount: recent.length,
    totalBackupBytes: totalBytes,
    lastRunAt: meta?.lastRunAt || null,
    lastError: meta?.lastError || null,
    lastObjectPath: meta?.lastObjectPath || null,
  };
}
