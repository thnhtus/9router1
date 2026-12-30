import { getAdapter } from "../driver.js";
import { parseJson, stringifyJson } from "../helpers/jsonCol.js";
import { isPostgresEnabled, pgQuery } from "../postgres.js";
import { supabaseEnabled } from "../supabaseRest.js";
import { isHeavyOffloadEnabled, isOffloadEnabled, markBackendError, resolveBackend } from "../storage/resolver.js";
import { enqueueObservability } from "../storage/observabilityQueue.js";
import { supaDelete, supaGet, supaGetAll, supaGetWithCount, supaUpsert } from "../storage/remote.js";

const DEFAULT_MAX_RECORDS = 200;
const DEFAULT_HARNESS_MAX_RECORDS = 1000;
const DEFAULT_BATCH_SIZE = 20;
const DEFAULT_FLUSH_INTERVAL_MS = 5000;
const DEFAULT_MAX_JSON_SIZE = 4096 * 1024;
const CONFIG_CACHE_TTL_MS = 5000;

function parsePositiveInt(value, fallback) {
  const n = parseInt(String(value ?? ""), 10);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

function isHarnessProvider(provider) {
  return typeof provider === "string" && provider.startsWith("harness:");
}

let cachedConfig = null;
let cachedConfigTs = 0;

async function getObservabilityConfig() {
  if (cachedConfig && (Date.now() - cachedConfigTs) < CONFIG_CACHE_TTL_MS) return cachedConfig;
  try {
    const { getSettings } = await import("./settingsRepo.js");
    const settings = await getSettings();
    // ENABLE_REQUEST_LOGS only governs the file logger (open-sse/utils/requestLogger.js).
    // Using it here disabled this DB store whenever the documented default `false` was
    // present in .env — the dashboard toggle then showed observability as on while
    // nothing was recorded. OBSERVABILITY_ENABLED is the env switch for this store.
    const envFallback = process.env.OBSERVABILITY_ENABLED !== "false";
    const uiFlag = typeof settings.enableObservability === "boolean";
    const enabled = uiFlag
      ? settings.enableObservability
      : envFallback;

    cachedConfig = {
      enabled,
      maxRecords: parsePositiveInt(settings.observabilityMaxRecords ?? process.env.OBSERVABILITY_MAX_RECORDS, DEFAULT_MAX_RECORDS),
      harnessMaxRecords: parsePositiveInt(settings.observabilityHarnessMaxRecords ?? process.env.OBSERVABILITY_HARNESS_MAX_RECORDS, DEFAULT_HARNESS_MAX_RECORDS),
      batchSize: parsePositiveInt(settings.observabilityBatchSize ?? process.env.OBSERVABILITY_BATCH_SIZE, DEFAULT_BATCH_SIZE),
      flushIntervalMs: parsePositiveInt(settings.observabilityFlushIntervalMs ?? process.env.OBSERVABILITY_FLUSH_INTERVAL_MS, DEFAULT_FLUSH_INTERVAL_MS),
      maxJsonSize: parsePositiveInt(settings.observabilityMaxJsonSize ?? process.env.OBSERVABILITY_MAX_JSON_SIZE, 4096) * 1024,
    };
  } catch {
    cachedConfig = {
      enabled: false,
      maxRecords: DEFAULT_MAX_RECORDS,
      harnessMaxRecords: DEFAULT_HARNESS_MAX_RECORDS,
      batchSize: DEFAULT_BATCH_SIZE,
      flushIntervalMs: DEFAULT_FLUSH_INTERVAL_MS,
      maxJsonSize: DEFAULT_MAX_JSON_SIZE,
    };
  }
  cachedConfigTs = Date.now();
  return cachedConfig;
}

let writeBuffer = [];
let flushTimer = null;
let isFlushing = false;

function sanitizeHeaders(headers) {
  if (!headers || typeof headers !== "object") return {};
  const sensitiveKeys = ["authorization", "x-api-key", "cookie", "token", "api-key"];
  const sanitized = { ...headers };
  for (const key of Object.keys(sanitized)) {
    if (sensitiveKeys.some((s) => key.toLowerCase().includes(s))) delete sanitized[key];
  }
  return sanitized;
}

function generateDetailId(model) {
  const timestamp = new Date().toISOString();
  const random = Math.random().toString(36).substring(2, 8);
  const modelPart = model ? model.replace(/[^a-zA-Z0-9-]/g, "-") : "unknown";
  return `${timestamp}-${random}-${modelPart}`;
}

function truncateField(obj, maxSize) {
  const str = JSON.stringify(obj || {});
  if (str.length > maxSize) {
    return { _truncated: true, _originalSize: str.length, _preview: str.substring(0, 200) };
  }
  return obj || {};
}

const INSERT_SQL = `INSERT INTO requestDetails(id, timestamp, provider, model, connectionId, status, data) VALUES(?, ?, ?, ?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET timestamp = excluded.timestamp, provider = excluded.provider, model = excluded.model, connectionId = excluded.connectionId, status = excluded.status, data = excluded.data`;

function buildRecord(item, config) {
  if (!item.id) item.id = generateDetailId(item.model);
  if (!item.timestamp) item.timestamp = new Date().toISOString();
  if (item.request?.headers) item.request.headers = sanitizeHeaders(item.request.headers);
  return {
    id: item.id,
    provider: item.provider || null,
    model: item.model || null,
    connectionId: item.connectionId || null,
    sessionId: item.sessionId || null,
    timestamp: item.timestamp,
    status: item.status || null,
    latency: item.latency || {},
    tokens: item.tokens || {},
    request: truncateField(item.request, config.maxJsonSize),
    providerRequest: truncateField(item.providerRequest, config.maxJsonSize),
    providerResponse: truncateField(item.providerResponse, config.maxJsonSize),
    response: truncateField(item.response, config.maxJsonSize),
    pxpipe: item.pxpipe || undefined,
    tokenSavers: item.tokenSavers || undefined,
    traceId: item.traceId || null,
  };
}

async function writeBatchPg(items, config) {
  for (const item of items) {
    const record = buildRecord(item, config);
    const res = await pgQuery(
      `INSERT INTO "requestDetails"(id, timestamp, provider, model, "connectionId", status, data)
       VALUES($1,$2::timestamptz,$3,$4,$5,$6,$7::jsonb)
       ON CONFLICT(id) DO UPDATE SET timestamp=EXCLUDED.timestamp, provider=EXCLUDED.provider, model=EXCLUDED.model, "connectionId"=EXCLUDED."connectionId", status=EXCLUDED.status, data=EXCLUDED.data`,
      [record.id, record.timestamp, record.provider, record.model, record.connectionId, record.status, stringifyJson(record)]
    );
    if (!res) throw new Error("postgres requestDetails insert failed");
  }
  const regularLimit = parsePositiveInt(config?.maxRecords, DEFAULT_MAX_RECORDS);
  const harnessLimit = parsePositiveInt(config?.harnessMaxRecords, DEFAULT_HARNESS_MAX_RECORDS);

  const harnessCnt = await pgQuery(`SELECT COUNT(*)::int as c FROM "requestDetails" WHERE provider LIKE 'harness:%'`);
  const hc = harnessCnt?.rows?.[0]?.c || 0;
  if (hc > harnessLimit) {
    await pgQuery(
      `DELETE FROM "requestDetails" WHERE id IN (SELECT id FROM "requestDetails" WHERE provider LIKE 'harness:%' ORDER BY timestamp ASC LIMIT $1)`,
      [hc - harnessLimit]
    );
  }

  const regularCnt = await pgQuery(`SELECT COUNT(*)::int as c FROM "requestDetails" WHERE provider IS NULL OR provider NOT LIKE 'harness:%'`);
  const rc = regularCnt?.rows?.[0]?.c || 0;
  if (rc > regularLimit) {
    await pgQuery(
      `DELETE FROM "requestDetails" WHERE id IN (SELECT id FROM "requestDetails" WHERE provider IS NULL OR provider NOT LIKE 'harness:%' ORDER BY timestamp ASC LIMIT $1)`,
      [rc - regularLimit]
    );
  }
}

function writeBatch(db, items, config) {
  const regularLimit = parsePositiveInt(config?.maxRecords, DEFAULT_MAX_RECORDS);
  const harnessLimit = parsePositiveInt(config?.harnessMaxRecords, DEFAULT_HARNESS_MAX_RECORDS);

  db.transaction(() => {
    for (const item of items) {
      const record = buildRecord(item, config);
      db.run(INSERT_SQL, [record.id, record.timestamp, record.provider, record.model, record.connectionId, record.status, stringifyJson(record)]);
    }
    const harnessCnt = db.get(`SELECT COUNT(*) as c FROM requestDetails WHERE provider LIKE 'harness:%'`);
    if (harnessCnt && harnessCnt.c > harnessLimit) {
      db.run(
        `DELETE FROM requestDetails WHERE id IN (SELECT id FROM requestDetails WHERE provider LIKE 'harness:%' ORDER BY timestamp ASC LIMIT ?)`,
        [harnessCnt.c - harnessLimit]
      );
    }
    const regularCnt = db.get(`SELECT COUNT(*) as c FROM requestDetails WHERE provider IS NULL OR provider NOT LIKE 'harness:%'`);
    if (regularCnt && regularCnt.c > regularLimit) {
      db.run(
        `DELETE FROM requestDetails WHERE id IN (SELECT id FROM requestDetails WHERE provider IS NULL OR provider NOT LIKE 'harness:%' ORDER BY timestamp ASC LIMIT ?)`,
        [regularCnt.c - regularLimit]
      );
    }
  });
}

async function pruneRequestDetailsSupa(maxRecords, harnessMaxRecords = DEFAULT_HARNESS_MAX_RECORDS) {
  const regularLimit = parsePositiveInt(maxRecords, DEFAULT_MAX_RECORDS);
  const harnessLimit = parsePositiveInt(harnessMaxRecords, DEFAULT_HARNESS_MAX_RECORDS);
  const maxFetch = Math.max(5000, regularLimit + harnessLimit + 500);
  const rows = await supaGetAll("requestDetails", "select=id,provider&order=timestamp.asc", {
    pageSize: 1000,
    maxRows: maxFetch,
  });
  if (!Array.isArray(rows) || rows.length === 0) return;

  const harnessIds = [];
  const regularIds = [];
  for (const r of rows) {
    if (!r?.id) continue;
    if (isHarnessProvider(r.provider)) harnessIds.push(r.id);
    else regularIds.push(r.id);
  }

  const toDelete = [];
  if (harnessIds.length > harnessLimit) {
    toDelete.push(...harnessIds.slice(0, harnessIds.length - harnessLimit));
  }
  if (regularIds.length > regularLimit) {
    toDelete.push(...regularIds.slice(0, regularIds.length - regularLimit));
  }

  for (let i = 0; i < toDelete.length; i += 100) {
    const batch = toDelete.slice(i, i + 100).map((id) => encodeURIComponent(id)).join(",");
    await supaDelete("requestDetails", `id=in.(${batch})`);
  }
}

async function writeBatchSupa(items, config) {
  const records = items.map((item) => buildRecord(item, config));
  // Large request payloads (avg ~400KB, max ~6MB): send one row per REST request
  // so a 20-row batch cannot exceed the 15s Supabase request timeout.
  for (const r of records) {
    await supaUpsert("requestDetails", [{
      id: r.id, timestamp: r.timestamp, provider: r.provider, model: r.model,
      connectionId: r.connectionId, status: r.status, data: r,
    }], { onConflict: "id", resolution: "merge-duplicates" });
  }
  await pruneRequestDetailsSupa(config?.maxRecords, config?.harnessMaxRecords);
}

function remoteEnvConfigured() {
  return isOffloadEnabled() && isHeavyOffloadEnabled("requestDetails") && (isPostgresEnabled() || supabaseEnabled());
}
function remoteConfigured() {
  return remoteEnvConfigured() && resolveBackend("requestDetails") !== "sqlite";
}

async function sendRemoteBatch(items, config) {
  if (resolveBackend("requestDetails") === "sqlite") throw new Error("remote backend in configuration backoff");
  if (isPostgresEnabled()) {
    try {
      await writeBatchPg(items, config);
      await import("../storage/resolver.js").then((m) => m.markBackendSuccess("requestDetails", "postgres")).catch(() => {});
      return;
    } catch (e) {
      markBackendError("requestDetails", "postgres", e);
      if (!supabaseEnabled()) throw e;
    }
  }
  if (supabaseEnabled()) {
    await writeBatchSupa(items, config);
    return;
  }
  throw new Error("no remote backend configured");
}

async function flushToDatabase() {
  if (isFlushing) return;
  if (writeBuffer.length === 0) return;
  isFlushing = true;
  try {
    while (writeBuffer.length > 0) {
      const items = writeBuffer.splice(0, writeBuffer.length);
      const config = await getObservabilityConfig();
      if (remoteEnvConfigured()) {
        try {
          await sendRemoteBatch(items, config);
        } catch (e) {
          console.error("[requestDetailsRepo] remote batch write failed, queued:", e?.message || e);
          enqueueObservability("requestDetails", {
            items,
            config: {
              maxRecords: config.maxRecords,
              harnessMaxRecords: config.harnessMaxRecords,
              maxJsonSize: config.maxJsonSize,
            },
          }, async (payload) => {
            await sendRemoteBatch(payload.items, payload.config);
          });
        }
        continue;
      }
      const db = await getAdapter();
      writeBatch(db, items, config);
    }
  } catch (e) {
    console.error("[requestDetailsRepo] Batch write failed:", e);
  } finally {
    isFlushing = false;
  }
}



function rowData(row) { return row?.data && typeof row.data === "object" ? row.data : parseJson(row?.data, {}); }

async function remoteRequestDetails(filter) {
  if (!remoteConfigured()) return null;
  try {
    // Lightweight metadata from both stores, then hydrate only the requested page.
    const qs = ["select=id,timestamp,provider,model,connection_id,status", "order=timestamp.desc"];
    if (filter.provider) qs.push(`provider=eq.${encodeURIComponent(filter.provider)}`);
    if (filter.model) qs.push(`model=eq.${encodeURIComponent(filter.model)}`);
    if (filter.connectionId) qs.push(`connection_id=eq.${encodeURIComponent(filter.connectionId)}`);
    if (filter.status) qs.push(`status=eq.${encodeURIComponent(filter.status)}`);
    if (filter.startDate) qs.push(`timestamp=gte.${encodeURIComponent(new Date(filter.startDate).toISOString())}`);
    if (filter.endDate) qs.push(`timestamp=lte.${encodeURIComponent(new Date(filter.endDate).toISOString())}`);
    const remoteLight = await supaGetAll("requestDetails", qs.join("&"), { pageSize: 1000, maxRows: 100000 });
    const byId = new Map();
    for (const r of remoteLight) byId.set(r.id, { id: r.id, timestamp: r.timestamp, provider: r.provider, model: r.model });
    const db = await getAdapter();
    const conds = []; const params = [];
    if (filter.provider) { conds.push("provider = ?"); params.push(filter.provider); }
    if (filter.model) { conds.push("model = ?"); params.push(filter.model); }
    if (filter.connectionId) { conds.push("connectionId = ?"); params.push(filter.connectionId); }
    if (filter.status) { conds.push("status = ?"); params.push(filter.status); }
    if (filter.startDate) { conds.push("timestamp >= ?"); params.push(new Date(filter.startDate).toISOString()); }
    if (filter.endDate) { conds.push("timestamp <= ?"); params.push(new Date(filter.endDate).toISOString()); }
    const legacy = db.all(`SELECT id, timestamp, provider, model FROM requestDetails ${conds.length ? `WHERE ${conds.join(" AND ")}` : ""} ORDER BY timestamp DESC`, params);
    for (const r of legacy) if (!byId.has(r.id)) byId.set(r.id, { id: r.id, timestamp: r.timestamp, provider: r.provider, model: r.model });
    const all = [...byId.values()].sort((a, b) => String(b.timestamp).localeCompare(String(a.timestamp)));
    const total = all.length;
    if (!total) return null;
    const page = filter.page || 1;
    const pageSize = filter.pageSize || 50;
    const offset = (page - 1) * pageSize;
    const pageIds = all.slice(offset, offset + pageSize).map((r) => r.id);
    if (!pageIds.length) return { details: [], pagination: { page, pageSize, totalItems: total, totalPages: Math.ceil(total / pageSize), hasNext: false, hasPrev: page > 1 } };
    const idList = pageIds.map((id) => encodeURIComponent(id)).join(",");
    const detailMap = new Map();
    let remoteRows = [];
    try { remoteRows = await supaGet("requestDetails", `select=*&id=in.(${idList})&limit=${pageIds.length}`); } catch { remoteRows = []; }
    for (const r of remoteRows || []) detailMap.set(r.id, rowData(r));
    const legacyFull = db.all(`SELECT id, data FROM requestDetails WHERE id IN (${pageIds.map(() => "?").join(",")})`, pageIds);
    for (const r of legacyFull) if (!detailMap.has(r.id) && r.data != null) detailMap.set(r.id, parseJson(r.data, {}));
    const details = pageIds.map((id) => detailMap.get(id)).filter(Boolean);
    const totalPages = Math.ceil(total / pageSize);
    return { details, pagination: { page, pageSize, totalItems: total, totalPages, hasNext: page < totalPages, hasPrev: page > 1 } };
  } catch (e) {
    console.warn("[requestDetailsRepo] remote read failed, trying legacy SQLite:", e?.message || e);
    return null;
  }
}

async function remoteRecentHarnessRows(limit) {
  if (!remoteConfigured()) return null;
  try {
    const rows = await supaGet("requestDetails", `select=*&provider=like.harness%3A*&order=timestamp.desc&limit=${limit}`);
    const remote = Array.isArray(rows) ? rows.map(rowData) : [];
    const db = await getAdapter();
    const legacy = db.all(`SELECT data FROM requestDetails WHERE provider LIKE 'harness:%' ORDER BY timestamp DESC LIMIT ?`, [limit]).map((r) => parseJson(r.data, null));
    const byId = new Map();
    for (const r of [...legacy, ...remote]) if (r) byId.set(r.id || `${r.sessionId}|${r.timestamp}|${r.model}`, r);
    return [...byId.values()].sort((a, b) => String(b.timestamp).localeCompare(String(a.timestamp))).slice(0, limit);
  } catch (e) {
    console.warn("[requestDetailsRepo] remote harness read failed:", e?.message || e);
    return null;
  }
}

export async function saveRequestDetail(detail) {
  // Usage-driven adaptive learning: a terminal finish_reason=length response
  // reveals the provider's real output cap (the advertised catalog ceiling is
  // often higher for :free routed models). Non-blocking, fail-open, lazily
  // imported (avoids any load-time import cycle); initiated before the
  // observability gate so in-memory learning runs even if persistence is off.
  try {
    import("open-sse/services/requestShape.js")
      .then((m) => m.observeLengthCapFromRequestDetail?.(detail))
      .catch(() => { /* learning is best-effort */ });
  } catch { /* learning must never affect request-detail persistence */ }

  const config = await getObservabilityConfig();
  if (!config.enabled) {return;}

  writeBuffer.push(detail);

  // Trigger immediate flush if batch threshold reached.
  // flushToDatabase() drains entire buffer in a loop, so all pushes during await are persisted.
  if (writeBuffer.length >= config.batchSize) {
    if (flushTimer) { clearTimeout(flushTimer); flushTimer = null; }
    flushToDatabase().catch((e) => console.error("[requestDetailsRepo] flush err:", e));
  } else if (!flushTimer) {
    flushTimer = setTimeout(() => {
      flushTimer = null;
      flushToDatabase().catch(() => {});
    }, config.flushIntervalMs);
  }
}

export async function getRequestDetails(filter = {}) {
  const remote = await remoteRequestDetails(filter);
  if (remote) return remote;
  const db = await getAdapter();
  const conds = [];
  const params = [];

  if (filter.provider) { conds.push("provider = ?"); params.push(filter.provider); }
  if (filter.model) { conds.push("model = ?"); params.push(filter.model); }
  if (filter.connectionId) { conds.push("connectionId = ?"); params.push(filter.connectionId); }
  if (filter.status) { conds.push("status = ?"); params.push(filter.status); }
  if (filter.startDate) { conds.push("timestamp >= ?"); params.push(new Date(filter.startDate).toISOString()); }
  if (filter.endDate) { conds.push("timestamp <= ?"); params.push(new Date(filter.endDate).toISOString()); }

  const where = conds.length ? `WHERE ${conds.join(" AND ")}` : "";
  const cntRow = db.get(`SELECT COUNT(*) as c FROM requestDetails ${where}`, params);
  const totalItems = cntRow ? cntRow.c : 0;

  const page = filter.page || 1;
  const pageSize = filter.pageSize || 50;
  const totalPages = Math.ceil(totalItems / pageSize);
  const offset = (page - 1) * pageSize;

  const rows = db.all(
    `SELECT data FROM requestDetails ${where} ORDER BY timestamp DESC LIMIT ? OFFSET ?`,
    [...params, pageSize, offset]
  );
  const details = rows.map((r) => parseJson(r.data, {}));

  return {
    details,
    pagination: { page, pageSize, totalItems, totalPages, hasNext: page < totalPages, hasPrev: page > 1 },
  };
}

// Harness turns are stored as rows with provider='harness:<name>'. Aggregate them so the
// dashboard can show what harnesses captured and offer manual Jev evaluation.
export async function listHarnessSessions({ limit = 50 } = {}) {
  const lim = Math.max(1, Math.min(500, limit));
  let details = await remoteRecentHarnessRows(lim);
  if (!details) {
    const db = await getAdapter();
    const rows = db.all(`SELECT data FROM requestDetails WHERE provider LIKE 'harness:%' ORDER BY timestamp DESC LIMIT ?`, [lim]);
    details = rows.map((r) => parseJson(r.data, null));
  }
  const bySession = new Map();
  for (const d of details) {
    if (!d?.sessionId) continue;
    let s = bySession.get(d.sessionId);
    if (!s) {
      s = { sessionId: d.sessionId, harness: String(d.provider || "").replace(/^harness:/, ""), count: 0, errors: 0, providers: new Set(), models: new Set(), firstAt: d.timestamp, lastAt: d.timestamp };
      bySession.set(d.sessionId, s);
    }
    if (d.timestamp < s.firstAt) s.firstAt = d.timestamp;
    if (d.timestamp > s.lastAt) s.lastAt = d.timestamp;
    s.count += 1;
    if (d.status === "error") s.errors += 1;
    if (d.provider) s.providers.add(d.provider);
    if (d.model) s.models.add(d.model);
  }
  return [...bySession.values()].sort((a, b) => String(b.lastAt).localeCompare(String(a.lastAt))).map((s) => ({ ...s, providers: [...s.providers], models: [...s.models] }));
}

export async function getHarnessSessionDetail(sessionId, { limit = 50 } = {}) {
  const lim = Math.max(1, Math.min(500, limit));
  let details = await remoteRecentHarnessRows(lim);
  if (!details) {
    const db = await getAdapter();
    const rows = db.all(`SELECT data FROM requestDetails WHERE provider LIKE 'harness:%' ORDER BY timestamp DESC LIMIT ?`, [lim]);
    details = rows.map((r) => parseJson(r.data, null));
  }
  return details
    .filter((d) => d && d.sessionId === sessionId)
    .sort((a, b) => String(a.timestamp).localeCompare(String(b.timestamp)));
}

export async function getDistinctProviders() {
  const providers = new Set();
  if (remoteConfigured()) {
    try {
      const rows = await supaGet("requestDetails", "select=provider&provider=not.is.null&order=provider.asc&limit=5000");
      for (const r of rows || []) if (r.provider) providers.add(r.provider);
    } catch { /* fall through to SQLite */ }
  }
  const db = await getAdapter();
  for (const r of db.all(`SELECT DISTINCT provider FROM requestDetails WHERE provider IS NOT NULL ORDER BY provider ASC`)) providers.add(r.provider);
  return [...providers].sort();
}

export async function getRequestDetailById(id) {
  if (remoteConfigured()) {
    try {
      const rows = await supaGet("requestDetails", `select=*&id=eq.${encodeURIComponent(id)}&limit=1`);
      if (Array.isArray(rows) && rows[0]) return rowData(rows[0]);
    } catch { /* fall through */ }
  }
  const db = await getAdapter();
  const row = db.get(`SELECT data FROM requestDetails WHERE id = ?`, [id]);
  return row ? parseJson(row.data, null) : null;
}

const _shutdownHandler = async () => {
  if (flushTimer) { clearTimeout(flushTimer); flushTimer = null; }
  if (writeBuffer.length > 0) await flushToDatabase();
};

function ensureShutdownHandler() {
  process.off("beforeExit", _shutdownHandler);
  process.off("SIGINT", _shutdownHandler);
  process.off("SIGTERM", _shutdownHandler);
  process.off("exit", _shutdownHandler);

  process.on("beforeExit", _shutdownHandler);
  process.on("SIGINT", _shutdownHandler);
  process.on("SIGTERM", _shutdownHandler);
  process.on("exit", _shutdownHandler);
}

ensureShutdownHandler();

export const __test__ = {
  sanitizeHeaders,
  DEFAULT_MAX_RECORDS,
  DEFAULT_HARNESS_MAX_RECORDS,
  parsePositiveInt,
  isHarnessProvider,
  writeBatch,
  writeBatchPg,
  pruneRequestDetailsSupa,
};
