// Gzip archive worker for Tier 2 heavy local SQLite entities -> Supabase Storage `archives` bucket (spec 052).
// Local-first, fail-open: upload MUST succeed & verify before any local SQLite row is deleted.

import crypto from "node:crypto";
import { gzipSync, gunzipSync } from "node:zlib";
import { getAdapter } from "../driver.js";
import {
  storageEnabled,
  uploadObject,
  downloadObject,
  headObject,
  deleteObjects,
} from "./supabaseStorage.js";
import {
  recordArchive,
  markArchivePruned,
  getArchiveByPath,
  listOldestArchives,
  deleteArchiveRecord,
  getTotalArchivedBytes,
  setStorageMeta,
  getStorageMeta,
} from "./archiveManifest.js";

export const ARCHIVE_BUCKET = "archives";
export const ARCHIVE_META_KEY = "supabase_archive_status";

export const ARCHIVABLE_ENTITIES = {
  requestDetails: {
    table: "requestDetails",
    tsCol: "timestamp",
    idCol: "id",
    extraWhere: "",
  },
  modelAgentRuns: {
    table: "modelAgentRuns",
    tsCol: "createdAt",
    idCol: "id",
    // Never archive active/queued runs
    extraWhere: "AND status NOT IN ('queued', 'running')",
  },
  jevLogs: {
    table: "jevLogs",
    tsCol: "createdAt",
    idCol: "id",
    extraWhere: "",
  },
};

const MB = 1024 * 1024;

function envNum(name, fallback, min = 1) {
  const raw = process.env[name];
  if (raw === undefined || raw === "") return fallback;
  const n = Number(raw);
  return Number.isFinite(n) && n >= min ? n : fallback;
}

export function getArchiveConfig(overrides = {}) {
  const afterDays = overrides.afterDays ?? envNum("ARCHIVE_AFTER_DAYS", 7, 0);
  const batchRows = overrides.batchRows ?? envNum("ARCHIVE_BATCH_ROWS", 200, 1);
  const maxFileMb = overrides.maxFileMb ?? envNum("ARCHIVE_MAX_FILE_MB", 25, 1);
  const softMb = overrides.softMb ?? envNum("STORAGE_ARCHIVE_SOFT_MB", 700, 1);
  const hardMb = overrides.hardMb ?? envNum("STORAGE_ARCHIVE_HARD_MB", 850, 1);
  return {
    enabled: process.env.SUPABASE_ARCHIVE_ENABLED === "true",
    afterDays,
    batchRows,
    maxFileBytes: Math.floor(maxFileMb * MB),
    softMb,
    hardMb,
    softBytes: Math.floor(softMb * MB),
    hardBytes: Math.floor(hardMb * MB),
  };
}

export function archiveEnabled() {
  return process.env.SUPABASE_ARCHIVE_ENABLED === "true" && storageEnabled();
}

export function sha256Hex(buf) {
  return crypto.createHash("sha256").update(buf).digest("hex");
}

function sanitizeTsForPath(ts) {
  return String(ts || new Date().toISOString())
    .replace(/[:.]/g, "-")
    .replace(/[^a-zA-Z0-9_-]/g, "");
}

function datePathPrefix(ts) {
  const d = ts ? new Date(ts) : new Date();
  const safe = Number.isNaN(d.getTime()) ? new Date() : d;
  const yyyy = String(safe.getUTCFullYear());
  const mm = String(safe.getUTCMonth() + 1).padStart(2, "0");
  const dd = String(safe.getUTCDate()).padStart(2, "0");
  return `${yyyy}/${mm}/${dd}`;
}

/**
 * Serialize rows to JSONL, gzip compress, and compute SHA-256 + byte sizes.
 */
export function compressRowsToJsonlGz(rows) {
  const lines = rows.map((r) => JSON.stringify(r)).join("\n") + (rows.length ? "\n" : "");
  const rawBuf = Buffer.from(lines, "utf8");
  const gzBuf = gzipSync(rawBuf, { level: 6 });
  return {
    gzBuf,
    rawBytes: rawBuf.byteLength,
    gzBytes: gzBuf.byteLength,
    sha256: sha256Hex(gzBuf),
    compressionRatio: rawBuf.byteLength > 0 ? 1 - gzBuf.byteLength / rawBuf.byteLength : 0,
  };
}

/**
 * Decompress a .jsonl.gz Buffer back to an array of parsed row objects.
 */
export function decompressJsonlGz(gzBuf) {
  const raw = gunzipSync(Buffer.isBuffer(gzBuf) ? gzBuf : Buffer.from(gzBuf)).toString("utf8");
  return raw
    .split("\n")
    .filter((line) => line.trim().length > 0)
    .map((line) => JSON.parse(line));
}

function buildObjectPath(entity, minTs, maxTs, sha256) {
  const datePart = datePathPrefix(maxTs || minTs);
  const shortHash = sha256.slice(0, 12);
  return `${entity}/${datePart}/${sanitizeTsForPath(minTs)}-${sanitizeTsForPath(maxTs)}-${shortHash}.jsonl.gz`;
}

/**
 * Enforce soft/hard storage caps on `archives` bucket using FIFO pruning.
 * Never throws; returns { prunedCount, prunedBytes, totalBytes, withinHardCap }.
 */
export async function enforceArchiveQuota(incomingBytes, config = getArchiveConfig(), deps = {}) {
  const deleteFn = deps.deleteObjects || deleteObjects;
  const { totalBytes: initialTotal } = await getTotalArchivedBytes(ARCHIVE_BUCKET);
  let totalBytes = initialTotal;
  let prunedCount = 0;
  let prunedBytes = 0;

  if (totalBytes + incomingBytes > config.softBytes) {
    const oldest = await listOldestArchives(ARCHIVE_BUCKET, 100);
    for (const item of oldest) {
      if (totalBytes + incomingBytes <= config.softBytes) break;
      try {
        await deleteFn(ARCHIVE_BUCKET, [item.objectPath]);
        await deleteArchiveRecord(item.objectPath);
        totalBytes = Math.max(0, totalBytes - item.gzBytes);
        prunedCount += 1;
        prunedBytes += item.gzBytes;
      } catch (err) {
        // Stop FIFO pruning on remote error; evaluate hard cap below
        break;
      }
    }
  }

  return {
    prunedCount,
    prunedBytes,
    totalBytes,
    withinHardCap: totalBytes + incomingBytes <= config.hardBytes,
  };
}

/**
 * Select candidate rows older than `cutoffIso` for a single entity.
 */
async function selectCandidateRows(entity, cutoffIso, batchRows) {
  const spec = ARCHIVABLE_ENTITIES[entity];
  if (!spec) throw new Error(`Unsupported archive entity: ${entity}`);
  const db = await getAdapter();
  return db.all(
    `SELECT * FROM ${spec.table}
     WHERE ${spec.tsCol} < ? ${spec.extraWhere}
     ORDER BY ${spec.tsCol} ASC, ${spec.idCol} ASC
     LIMIT ?`,
    [cutoffIso, batchRows]
  );
}

/**
 * Delete archived rows from SQLite strictly by primary key IDs.
 */
async function deleteLocalRowsByIds(entity, ids) {
  if (!ids.length) return 0;
  const spec = ARCHIVABLE_ENTITIES[entity];
  const db = await getAdapter();
  const placeholders = ids.map(() => "?").join(",");
  db.run(`DELETE FROM ${spec.table} WHERE ${spec.idCol} IN (${placeholders})`, ids);
  return ids.length;
}

/**
 * Archive one entity batch (or all batches up to maxBatches).
 * When `dryRun` is true, computes stats without uploading or deleting anything.
 */
export async function archiveEntity(entity, options = {}) {
  const config = getArchiveConfig(options);
  const spec = ARCHIVABLE_ENTITIES[entity];
  if (!spec) throw new Error(`Unsupported archive entity: ${entity}`);

  const dryRun = Boolean(options.dryRun);
  const maxBatches = Math.max(1, Number(options.maxBatches || 10));
  const cutoffIso =
    options.cutoffIso || new Date(Date.now() - config.afterDays * 86_400_000).toISOString();

  const uploadFn = options.uploadObject || uploadObject;
  const headFn = options.headObject || headObject;
  const deleteFn = options.deleteObjects || deleteObjects;

  if (!dryRun && !options.uploadObject && !storageEnabled()) {
    return { entity, ok: false, skipped: true, reason: "storage_not_configured", archivedRows: 0 };
  }

  let archivedRows = 0;
  let uploadedObjects = 0;
  let totalRawBytes = 0;
  let totalGzBytes = 0;
  let totalPrunedQuotaCount = 0;
  const objects = [];
  let lastError = null;

  for (let b = 0; b < maxBatches; b++) {
    const rows = await selectCandidateRows(entity, cutoffIso, config.batchRows);
    if (!rows.length) break;

    let batch = rows;
    let compressed = compressRowsToJsonlGz(batch);

    // Split down if compressed file exceeds maxFileBytes (default 25 MB, under Supabase Free 50 MB limit)
    while (compressed.gzBytes > config.maxFileBytes && batch.length > 1) {
      batch = batch.slice(0, Math.max(1, Math.floor(batch.length / 2)));
      compressed = compressRowsToJsonlGz(batch);
    }

    const minTs = String(batch[0][spec.tsCol] || "");
    const maxTs = String(batch[batch.length - 1][spec.tsCol] || "");
    const objectPath = buildObjectPath(entity, minTs, maxTs, compressed.sha256);

    if (dryRun) {
      archivedRows += batch.length;
      totalRawBytes += compressed.rawBytes;
      totalGzBytes += compressed.gzBytes;
      objects.push({
        objectPath,
        rowCount: batch.length,
        minTs,
        maxTs,
        rawBytes: compressed.rawBytes,
        gzBytes: compressed.gzBytes,
        sha256: compressed.sha256,
        compressionRatio: compressed.compressionRatio,
      });
      // In dry-run mode rows aren't deleted so stop after first preview batch
      break;
    }

    // Check & enforce FIFO soft/hard quota
    const quota = await enforceArchiveQuota(compressed.gzBytes, config, { deleteObjects: deleteFn });
    totalPrunedQuotaCount += quota.prunedCount;
    if (!quota.withinHardCap) {
      lastError = `Storage archive hard cap (${config.hardMb} MB) would be exceeded`;
      break;
    }

    // Upload -> verify -> record manifest -> delete local -> mark local_pruned=1
    try {
      const uploadRes = await uploadFn(ARCHIVE_BUCKET, objectPath, compressed.gzBuf, {
        contentType: "application/gzip",
        upsert: true,
      });
      if (!uploadRes || uploadRes.ok !== true) {
        throw new Error("Upload did not return ok=true");
      }
      if (typeof uploadRes.bytes === "number" && uploadRes.bytes !== compressed.gzBytes) {
        throw new Error(`Upload byte size mismatch: expected ${compressed.gzBytes}, got ${uploadRes.bytes}`);
      }
      if (options.verifyHead !== false) {
        const meta = await headFn(ARCHIVE_BUCKET, objectPath);
        if (meta && meta.size > 0 && meta.size !== compressed.gzBytes) {
          throw new Error(`Remote HEAD size mismatch: expected ${compressed.gzBytes}, got ${meta.size}`);
        }
      }

      await recordArchive({
        bucket: ARCHIVE_BUCKET,
        objectPath,
        entity,
        rowCount: batch.length,
        minTs,
        maxTs,
        rawBytes: compressed.rawBytes,
        gzBytes: compressed.gzBytes,
        sha256: compressed.sha256,
        encrypted: false,
        redacted: false,
        localPruned: false,
      });

      const ids = batch.map((r) => r[spec.idCol]);
      await deleteLocalRowsByIds(entity, ids);
      await markArchivePruned(objectPath);

      archivedRows += batch.length;
      uploadedObjects += 1;
      totalRawBytes += compressed.rawBytes;
      totalGzBytes += compressed.gzBytes;
      objects.push({ objectPath, rowCount: batch.length, rawBytes: compressed.rawBytes, gzBytes: compressed.gzBytes, sha256: compressed.sha256 });
    } catch (err) {
      lastError = err?.message || String(err);
      break;
    }

    if (batch.length < config.batchRows) break;
  }

  return {
    entity,
    ok: !lastError,
    dryRun,
    archivedRows,
    uploadedObjects,
    rawBytes: totalRawBytes,
    gzBytes: totalGzBytes,
    quotaPruned: totalPrunedQuotaCount,
    objects,
    error: lastError,
  };
}

/**
 * Run archive across all configured entities. Fail-open: never throws.
 */
export async function runArchiveJob(options = {}) {
  const config = getArchiveConfig(options);
  const entities = options.entities
    ? (Array.isArray(options.entities) ? options.entities : [options.entities])
    : Object.keys(ARCHIVABLE_ENTITIES);

  if (!options.force && !options.dryRun && !config.enabled) {
    return { ok: true, skipped: true, reason: "disabled", results: [] };
  }

  const startedAt = new Date().toISOString();
  const results = [];
  let lastError = null;

  for (const entity of entities) {
    try {
      const r = await archiveEntity(entity, options);
      results.push(r);
      if (!r.ok && r.error) lastError = r.error;
    } catch (err) {
      const msg = err?.message || String(err);
      lastError = msg;
      results.push({ entity, ok: false, error: msg, archivedRows: 0 });
    }
  }

  if (!options.dryRun) {
    const totals = await getTotalArchivedBytes(ARCHIVE_BUCKET);
    await setStorageMeta(ARCHIVE_META_KEY, {
      lastRunAt: startedAt,
      lastError,
      totalBytes: totals.totalBytes,
      objectCount: totals.count,
    });
  }

  return {
    ok: !lastError,
    dryRun: Boolean(options.dryRun),
    startedAt,
    results,
    error: lastError,
  };
}

/**
 * Download, verify SHA-256 against manifest (when present), and decompress an archive object.
 */
export async function restoreArchive(objectPath, options = {}) {
  const downloadFn = options.downloadObject || downloadObject;
  const manifest = await getArchiveByPath(objectPath);
  const gzBuf = await downloadFn(ARCHIVE_BUCKET, objectPath);
  if (!gzBuf) return null;

  const actualSha = sha256Hex(gzBuf);
  if (manifest?.sha256 && actualSha !== manifest.sha256) {
    throw new Error(`Archive SHA-256 mismatch for ${objectPath}: expected ${manifest.sha256}, got ${actualSha}`);
  }

  const rows = decompressJsonlGz(gzBuf);
  return {
    objectPath,
    manifest,
    sha256: actualSha,
    gzBytes: gzBuf.byteLength,
    rowCount: rows.length,
    rows,
  };
}

export async function getArchiveStatus() {
  const config = getArchiveConfig();
  const meta = await getStorageMeta(ARCHIVE_META_KEY, {});
  const totals = await getTotalArchivedBytes(ARCHIVE_BUCKET);
  return {
    enabled: config.enabled,
    storageConfigured: storageEnabled(),
    lastRunAt: meta?.lastRunAt || null,
    lastError: meta?.lastError || null,
    totalArchivedBytes: totals.totalBytes,
    objectCount: totals.count,
    bucketSoftLimitMb: config.softMb,
    bucketHardLimitMb: config.hardMb,
    afterDays: config.afterDays,
  };
}
