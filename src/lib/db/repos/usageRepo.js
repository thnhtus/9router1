import { EventEmitter } from "events";
import { getAdapter } from "../driver.js";
import { parseJson, stringifyJson } from "../helpers/jsonCol.js";
import { getMeta, setMeta } from "../helpers/metaStore.js";
import { recordComboCost, getCurrentCombo, getCurrentTraceId } from "open-sse/services/comboTrace.js";
import { getAgentTag } from "open-sse/services/agentTag.js";
import { isPostgresEnabled, pgQuery, pgTransaction } from "../postgres.js";
import { supabaseEnabled } from "../supabaseRest.js";
import { isOffloadEnabled, markBackendError, markBackendSuccess, resolveBackend } from "../storage/resolver.js";
import { enqueueOutbox, registerOutboxHandler } from "../storage/outbox.js";
import { supaGet, supaGetAll, supaRpc } from "../storage/remote.js";
import { usageDedupeKey } from "../storage/mapping.js";

function maskApiKey(key) {
  if (!key || typeof key !== "string") return null;
  const trimmed = key.trim();
  if (trimmed.length <= 12) return trimmed.charAt(0) + "***";
  // Keep the tail: keys sharing a machine-id prefix (team keys) must not collide.
  return trimmed.slice(0, 8) + "***" + trimmed.slice(-4);
}

// Pure helpers for prompt-cache accounting (spec 045).
export function computeCacheSavings({ cachedTokens = 0, cacheCreationTokens = 0, inputRate = 0, cachedRate, writeRate, cost = 0 } = {}) {
  const cached = Math.max(0, Number(cachedTokens) || 0);
  const created = Math.max(0, Number(cacheCreationTokens) || 0);
  const inRate = Math.max(0, Number(inputRate) || 0);
  const hasCachedRate = cachedRate !== undefined && cachedRate !== null;
  const hasWriteRate = writeRate !== undefined && writeRate !== null;
  const cRate = hasCachedRate ? Math.max(0, Number(cachedRate) || 0) : inRate;
  const wRate = hasWriteRate ? Math.max(0, Number(writeRate) || 0) : inRate;
  const pricingFallback = (cached > 0 && !hasCachedRate) || (created > 0 && !hasWriteRate);
  const netRaw = (cached * (inRate - cRate) - created * Math.max(0, wRate - inRate)) / 1_000_000;
  const net = Number.isFinite(netRaw) ? netRaw : 0;
  const gross = Number(cost) > 0 ? Number(cost) : 0;
  const rate = gross > 0 ? Math.max(0, Math.min(1, net / gross)) : 0;
  const hasActivity = cached > 0 || created > 0;
  const unamortized = hasActivity ? net <= 0 : false;
  return { net, rate, unamortized, pricingFallback };
}

export function computeHitRate({ cachedTokens = 0, cacheCreationTokens = 0, freshInputTokens = 0, threshold = 0.10 } = {}) {
  const cached = Math.max(0, Number(cachedTokens) || 0);
  const created = Math.max(0, Number(cacheCreationTokens) || 0);
  const fresh = Math.max(0, Number(freshInputTokens) || 0);
  const denom = cached + created + fresh;
  const value = denom > 0 ? cached / denom : 0;
  const warn = denom > 0 && value < Number(threshold || 0);
  return { value, threshold: Number(threshold || 0), warn };
}

const PENDING_TIMEOUT_MS = 60 * 1000;
const RING_CAP = 50;
const CONN_CACHE_TTL_MS = 30 * 1000;
const PERIOD_MS = { "24h": 86400000, "7d": 604800000, "30d": 2592000000, "60d": 5184000000 };

// In-memory state shared across Next.js modules
if (!global._pendingRequests) global._pendingRequests = { byModel: {}, byAccount: {} };
if (!global._lastErrorProvider) global._lastErrorProvider = { provider: "", ts: 0 };
if (!global._statsEmitter) {
  global._statsEmitter = new EventEmitter();
  global._statsEmitter.setMaxListeners(50);
}
if (!global._pendingTimers) global._pendingTimers = {};
if (!global._recentRing) global._recentRing = { items: [], initialized: false };
if (!global._connectionMapCache) global._connectionMapCache = { map: {}, ts: 0 };
if (!global._statsEmitTimers) global._statsEmitTimers = { pending: null, update: null };

const pendingRequests = global._pendingRequests;
const lastErrorProvider = global._lastErrorProvider;
const pendingTimers = global._pendingTimers;
const recentRing = global._recentRing;
const connCache = global._connectionMapCache;
const statsEmitTimers = global._statsEmitTimers;

export const statsEmitter = global._statsEmitter;

function scheduleStatsEvent(event, delayMs = 150) {
  const key = event === "update" ? "update" : "pending";
  if (statsEmitTimers[key]) return;
  statsEmitTimers[key] = setTimeout(() => {
    statsEmitTimers[key] = null;
    statsEmitter.emit(event);
  }, delayMs);
  statsEmitTimers[key]?.unref?.();
}

function getLocalDateKey(timestamp) {
  const d = timestamp ? new Date(timestamp) : new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

function addToCounter(target, key, values) {
  if (!target[key]) target[key] = { requests: 0, promptTokens: 0, completionTokens: 0, cachedTokens: 0, cacheCreationTokens: 0, cost: 0 };
  target[key].requests += values.requests || 1;
  target[key].promptTokens += values.promptTokens || 0;
  target[key].completionTokens += values.completionTokens || 0;
  target[key].cachedTokens += values.cachedTokens || 0;
  target[key].cacheCreationTokens = (target[key].cacheCreationTokens || 0) + (values.cacheCreationTokens || 0);
  target[key].cost += values.cost || 0;
  if (values.meta) Object.assign(target[key], values.meta);
}

export function aggregateEntryToDay(day, entry) {
  const promptTokens = entry.tokens?.prompt_tokens || entry.tokens?.input_tokens || 0;
  const completionTokens = entry.tokens?.completion_tokens || entry.tokens?.output_tokens || 0;
  const cachedTokens = entry.tokens?.cached_tokens || entry.tokens?.cache_read_input_tokens || 0;
  const cacheCreationTokens = entry.tokens?.cache_creation_input_tokens || 0;
  const cost = entry.cost || 0;
  const vals = { promptTokens, completionTokens, cachedTokens, cacheCreationTokens, cost };

  day.requests = (day.requests || 0) + 1;
  day.promptTokens = (day.promptTokens || 0) + promptTokens;
  day.completionTokens = (day.completionTokens || 0) + completionTokens;
  day.cachedTokens = (day.cachedTokens || 0) + cachedTokens;
  day.cacheCreationTokens = (day.cacheCreationTokens || 0) + cacheCreationTokens;
  day.cost = (day.cost || 0) + cost;

  day.byProvider ||= {};
  day.byModel ||= {};
  day.byCombo ||= {};
  day.byAccount ||= {};
  day.byApiKey ||= {};
  day.byEndpoint ||= {};
  day.byAgent ||= {};

  if (entry.provider) addToCounter(day.byProvider, entry.provider, vals);

  const modelKey = entry.provider ? `${entry.model}|${entry.provider}` : entry.model;
  addToCounter(day.byModel, modelKey, { ...vals, meta: { rawModel: entry.model, provider: entry.provider } });

  if (entry.combo) addToCounter(day.byCombo, entry.combo, { ...vals, meta: { rawModel: entry.combo } });

  if (entry.agent) {
    const { rig, seat } = entry.agent;
    addToCounter(day.byAgent, `${rig || "-"}|${seat || "-"}`, { ...vals, meta: { rig, seat } });
  }

  if (entry.connectionId) {
    addToCounter(day.byAccount, entry.connectionId, { ...vals, meta: { rawModel: entry.model, provider: entry.provider } });
  }

  const apiKeyVal = entry.apiKey && typeof entry.apiKey === "string" ? entry.apiKey : "local-no-key";
  const apiKeyMasked = maskApiKey(apiKeyVal);
  const akModelKey = `${apiKeyMasked || "local-no-key"}|${entry.model}|${entry.provider || "unknown"}`;
  addToCounter(day.byApiKey, akModelKey, { ...vals, meta: { rawModel: entry.model, provider: entry.provider, apiKey: entry.apiKey || null, apiKeyMasked } });

  const endpoint = entry.endpoint || "Unknown";
  const epKey = `${endpoint}|${entry.model}|${entry.provider || "unknown"}`;
  addToCounter(day.byEndpoint, epKey, { ...vals, meta: { endpoint, rawModel: entry.model, provider: entry.provider } });
  return day;
}

function pushToRing(entry) {
  recentRing.items.push(entry);
  if (recentRing.items.length > RING_CAP) {
    recentRing.items = recentRing.items.slice(-RING_CAP);
  }
}

async function getConnectionMapCached() {
  if (Date.now() - connCache.ts < CONN_CACHE_TTL_MS) return connCache.map;
  try {
    const { getProviderConnections } = await import("./connectionsRepo.js");
    const all = await getProviderConnections();
    const map = {};
    for (const c of all) map[c.id] = c.name || c.email || c.id;
    connCache.map = map;
    connCache.ts = Date.now();
  } catch {}
  return connCache.map;
}

async function ensureRingInitialized() {
  if (recentRing.initialized) return;
  recentRing.initialized = true;
  try {
    const db = await getAdapter();
    const rows = db.all(`SELECT timestamp, provider, model, connectionId, apiKey, endpoint, cost, status, tokens, meta FROM usageHistory ORDER BY id DESC LIMIT ?`, [RING_CAP]);
    recentRing.items = rows.reverse().map((r) => ({
      timestamp: r.timestamp, provider: r.provider, model: r.model, connectionId: r.connectionId,
      apiKey: r.apiKey, endpoint: r.endpoint, cost: r.cost, status: r.status,
      tokens: parseJson(r.tokens, {}),
      agent: parseJson(r.meta, {}).agent || null,
    }));
  } catch {}
}

async function calculateCost(provider, model, tokens) {
  if (!tokens || !provider || !model) return { cost: 0, costKnown: false };
  try {
    const { getPricingForModel } = await import("./pricingRepo.js");
    const pricing = await getPricingForModel(provider, model);
    // No pricing entry means "unknown", not "free" (ZERO_PRICING is a known $0).
    if (!pricing) return { cost: 0, costKnown: false };

    // Delegate the actual math to the single source of truth (avoids the two
    // copies drifting apart — see open-sse/providers/pricing.js for the
    // cache-inclusive prompt_tokens convention this assumes).
    const { calculateCostFromTokens } = await import("open-sse/providers/pricing.js");
    return { cost: calculateCostFromTokens(tokens, pricing), costKnown: true };
  } catch (e) {
    console.error("Error calculating cost:", e);
    return { cost: 0, costKnown: false };
  }
}

// A successful usage row: status absent, or neither a failure, an error, nor a
// pending placeholder. Mirrors the predicate used by getConnectionLastSuccessAt /
// the daily stats queries so every usage aggregate counts the same rows.
const SUCCESS_ROW_SQL = `(status IS NULL OR (UPPER(status) NOT LIKE '%FAIL%' AND UPPER(status) NOT LIKE '%ERROR%' AND UPPER(status) NOT LIKE '%PENDING%' AND UPPER(status) NOT LIKE '%CACHE_DIAG%'))`;

function usageMetaJson(entry) {
  const meta = { ...(entry.agent ? { agent: entry.agent } : {}) };
  if (typeof entry.costKnown === "boolean") meta.costKnown = entry.costKnown;
  return stringifyJson(meta);
}

export function trackPendingRequest(model, provider, connectionId, started, error = false) {
  const modelKey = provider ? `${model} (${provider})` : model;
  const timerKey = `${connectionId}|${modelKey}`;

  if (!pendingRequests.byModel[modelKey]) pendingRequests.byModel[modelKey] = 0;
  pendingRequests.byModel[modelKey] = Math.max(0, pendingRequests.byModel[modelKey] + (started ? 1 : -1));
  if (pendingRequests.byModel[modelKey] === 0) delete pendingRequests.byModel[modelKey];

  if (connectionId) {
    if (!pendingRequests.byAccount[connectionId]) pendingRequests.byAccount[connectionId] = {};
    if (!pendingRequests.byAccount[connectionId][modelKey]) pendingRequests.byAccount[connectionId][modelKey] = 0;
    pendingRequests.byAccount[connectionId][modelKey] = Math.max(0, pendingRequests.byAccount[connectionId][modelKey] + (started ? 1 : -1));
    if (pendingRequests.byAccount[connectionId][modelKey] === 0) {
      delete pendingRequests.byAccount[connectionId][modelKey];
      if (Object.keys(pendingRequests.byAccount[connectionId]).length === 0) {
        delete pendingRequests.byAccount[connectionId];
      }
    }
  }

  if (started) {
    clearTimeout(pendingTimers[timerKey]);
    pendingTimers[timerKey] = setTimeout(() => {
      delete pendingTimers[timerKey];
      if (pendingRequests.byModel[modelKey] > 0) delete pendingRequests.byModel[modelKey];
      if (connectionId && pendingRequests.byAccount[connectionId]?.[modelKey] > 0) {
        delete pendingRequests.byAccount[connectionId][modelKey];
        if (Object.keys(pendingRequests.byAccount[connectionId]).length === 0) {
          delete pendingRequests.byAccount[connectionId];
        }
      }
      scheduleStatsEvent("pending");
    }, PENDING_TIMEOUT_MS);
    pendingTimers[timerKey]?.unref?.();
  } else {
    // Only clear the sweep timer when no pending count remains for this key;
    // otherwise a leaked increment would never expire while other requests finish.
    const remaining = connectionId
      ? (pendingRequests.byAccount[connectionId]?.[modelKey] || 0)
      : (pendingRequests.byModel[modelKey] || 0);
    if (remaining <= 0) {
      clearTimeout(pendingTimers[timerKey]);
      delete pendingTimers[timerKey];
    }
  }

  if (!started && error && provider) {
    lastErrorProvider.provider = provider.toLowerCase();
    lastErrorProvider.ts = Date.now();
  }

  // [PENDING] console line removed; lifecycle is visible via "▶" and "📊 done" lines
  scheduleStatsEvent("pending");
}

export async function getActiveRequests() {
  const activeRequests = [];
  const connectionMap = await getConnectionMapCached();

  for (const [connectionId, models] of Object.entries(pendingRequests.byAccount)) {
    for (const [modelKey, count] of Object.entries(models)) {
      if (count > 0) {
        const accountName = connectionMap[connectionId] || `Account ${connectionId.slice(0, 8)}...`;
        const match = modelKey.match(/^(.*) \((.*)\)$/);
        activeRequests.push({
          model: match ? match[1] : modelKey,
          provider: match ? match[2] : "unknown",
          account: accountName, count,
        });
      }
    }
  }

  await ensureRingInitialized();
  const seen = new Set();
  const recentRequests = [...recentRing.items]
    .sort((a, b) => new Date(b.timestamp) - new Date(a.timestamp))
    .map((e) => {
      const t = e.tokens || {};
      return {
        timestamp: e.timestamp, model: e.model, provider: e.provider || "",
        promptTokens: t.prompt_tokens || t.input_tokens || 0,
        completionTokens: t.completion_tokens || t.output_tokens || 0,
        cachedTokens: t.cached_tokens || t.cache_read_input_tokens || 0,
        cacheCreationTokens: t.cache_creation_input_tokens || 0,
        status: e.status || "ok",
        rig: e.agent?.rig || null,
        seat: e.agent?.seat || null,
      };
    })
    .filter((e) => {
      const isFailed = typeof e.status === "string" && /fail/i.test(e.status);
      if (!isFailed && e.promptTokens === 0 && e.completionTokens === 0) return false;
      const minute = e.timestamp ? e.timestamp.slice(0, 16) : "";
      const key = `${e.model}|${e.provider}|${e.promptTokens}|${e.completionTokens}|${e.status}|${minute}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .slice(0, 20);

  const errorProvider = (Date.now() - lastErrorProvider.ts < 10000) ? lastErrorProvider.provider : "";
  return { activeRequests, recentRequests, errorProvider };
}

function remoteEnvConfigured() {
  return isOffloadEnabled() && (isPostgresEnabled() || supabaseEnabled());
}
function remoteConfigured() {
  return remoteEnvConfigured() && resolveBackend("usageHistory") !== "sqlite";
}

function usageMetaObject(entry) {
  const meta = { ...(entry.agent ? { agent: entry.agent } : {}) };
  if (typeof entry.costKnown === "boolean") meta.costKnown = entry.costKnown;
  return meta;
}

async function saveRequestUsageRemote(entry, promptTokens, completionTokens, dedupeKey, dateKey, delta) {
  const tokens = entry.tokens || {};
  if (isPostgresEnabled()) {
    const result = await pgTransaction(async (client) => {
      const existing = await client.query(`SELECT id, endpoint FROM "usageHistory" WHERE dedupe_key = $1 LIMIT 1`, [dedupeKey]);
      if (existing.rows?.[0]) {
        if (!existing.rows[0].endpoint && entry.endpoint) {
          await client.query(`UPDATE "usageHistory" SET endpoint = $1 WHERE id = $2`, [entry.endpoint, existing.rows[0].id]);
        }
        const cur = await client.query(`SELECT value FROM "appMeta" WHERE key = 'totalRequestsLifetime'`);
        return { inserted: false, id: existing.rows[0].id, totalRequestsLifetime: cur.rows?.[0]?.value || "0" };
      }
      const ins = await client.query(
        `INSERT INTO "usageHistory"(dedupe_key, timestamp, provider, model, combo, "connectionId", "apiKey", endpoint, "promptTokens", "completionTokens", cost, status, tokens, meta, "traceId")
         VALUES($1,$2::timestamptz,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13::jsonb,$14::jsonb,$15) RETURNING id`,
        [dedupeKey, entry.timestamp, entry.provider || null, entry.model || null, getCurrentCombo(), entry.connectionId || null,
          entry.apiKey || null, entry.endpoint || null, promptTokens, completionTokens, entry.cost || 0, entry.status || "ok",
          stringifyJson(tokens), stringifyJson(usageMetaObject(entry)), entry.traceId || null],
      );
      await client.query(`INSERT INTO "usageDaily"("dateKey", data) VALUES($1, $2::jsonb) ON CONFLICT("dateKey") DO UPDATE SET data = EXCLUDED.data`,
        [dateKey, stringifyJson(delta)]);
      const cur = await client.query(`SELECT value FROM "appMeta" WHERE key = 'totalRequestsLifetime'`);
      const next = (cur.rows?.[0] ? parseInt(cur.rows[0].value, 10) : 0) + 1;
      await client.query(`INSERT INTO "appMeta"(key, value) VALUES('totalRequestsLifetime', $1) ON CONFLICT(key) DO UPDATE SET value = EXCLUDED.value`, [String(next)]);
      return { inserted: true, id: ins.rows?.[0]?.id, totalRequestsLifetime: next };
    });
    if (result) {
      markBackendSuccess("usageHistory", "postgres");
      return result;
    }
    if (!supabaseEnabled()) throw new Error("postgres usage transaction failed");
  }
  if (supabaseEnabled()) {
    const res = await supaRpc("usageHistory", "record_usage", {
      p_dedupe_key: dedupeKey,
      p_timestamp: entry.timestamp,
      p_provider: entry.provider || null,
      p_model: entry.model || null,
      p_connection_id: entry.connectionId || null,
      p_api_key: entry.apiKey || null,
      p_endpoint: entry.endpoint || null,
      p_prompt_tokens: promptTokens,
      p_completion_tokens: completionTokens,
      p_cost: entry.cost || 0,
      p_status: entry.status || "ok",
      p_tokens: tokens,
      p_meta: usageMetaObject(entry),
      p_combo: getCurrentCombo() || entry.combo || null,
      p_trace_id: entry.traceId || null,
      p_date_key: dateKey,
      p_daily_delta: delta,
    });
    return res || { inserted: true };
  }
  throw new Error("no remote backend configured");
}

async function mirrorUsageSqlite(entry, promptTokens, completionTokens, tokens) {
  try {
    const db = await getAdapter();
    db.transaction(() => {
      const existing = db.get(
        `SELECT id, endpoint FROM usageHistory
         WHERE timestamp = ? AND COALESCE(provider, '') = COALESCE(?, '') AND COALESCE(model, '') = COALESCE(?, '')
           AND COALESCE(connectionId, '') = COALESCE(?, '') AND COALESCE(apiKey, '') = COALESCE(?, '')
           AND promptTokens = ? AND completionTokens = ? ORDER BY id DESC LIMIT 1`,
        [entry.timestamp, entry.provider || null, entry.model || null, entry.connectionId || null, entry.apiKey || null, promptTokens, completionTokens],
      );
      if (existing) {
        if (!existing.endpoint && entry.endpoint) db.run(`UPDATE usageHistory SET endpoint = ? WHERE id = ?`, [entry.endpoint, existing.id]);
        return;
      }
      db.run(
        `INSERT INTO usageHistory(timestamp, provider, model, combo, connectionId, apiKey, endpoint, promptTokens, completionTokens, cost, status, tokens, meta, traceId) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [entry.timestamp, entry.provider || null, entry.model || null, getCurrentCombo(), entry.connectionId || null, entry.apiKey || null, entry.endpoint || null, promptTokens, completionTokens, entry.cost || 0, entry.status || "ok", stringifyJson(tokens), usageMetaJson(entry), entry.traceId || null],
      );
      const dateKey = getLocalDateKey(entry.timestamp);
      const row = db.get(`SELECT data FROM usageDaily WHERE dateKey = ?`, [dateKey]);
      const day = row ? parseJson(row.data, {}) : { requests: 0, promptTokens: 0, completionTokens: 0, cost: 0, byProvider: {}, byModel: {}, byCombo: {}, byAccount: {}, byApiKey: {}, byEndpoint: {} };
      aggregateEntryToDay(day, entry);
      db.run(`INSERT INTO usageDaily(dateKey, data) VALUES(?, ?) ON CONFLICT(dateKey) DO UPDATE SET data = excluded.data`, [dateKey, stringifyJson(day)]);
      const cur = db.get(`SELECT value FROM _meta WHERE key = 'totalRequestsLifetime'`);
      const next = (cur ? parseInt(cur.value, 10) : 0) + 1;
      db.run(`INSERT INTO _meta(key, value) VALUES('totalRequestsLifetime', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value`, [String(next)]);
    });
  } catch (e) {
    console.warn("[usageRepo] sqlite read-cache mirror failed:", e?.message || e);
  }
}

registerOutboxHandler("usageHistory", async (payload) => {
  if (!remoteConfigured()) return;
  const entry = payload.entry;
  await saveRequestUsageRemote(entry, payload.promptTokens, payload.completionTokens, payload.dedupeKey, payload.dateKey, payload.delta);
});

export async function saveRequestUsage(entry) {
  try {
    const db = await getAdapter();

    if (!entry.timestamp) entry.timestamp = new Date().toISOString();
    if (!entry.combo) entry.combo = getCurrentCombo();
    // Spec 041 US4: attach the traceId of the combo run (request) when saving
    // usage for one of its attempts (inside the attempt's ALS context).
    if (!entry.traceId) entry.traceId = getCurrentTraceId();
    entry.agent = getAgentTag();
    const costResult = await calculateCost(entry.provider, entry.model, entry.tokens);
    entry.cost = costResult.cost;
    entry.costKnown = costResult.costKnown;
    recordComboCost(entry.cost, entry.tokens);

    const tokens = entry.tokens || {};
    const promptTokens = tokens.prompt_tokens || tokens.input_tokens || 0;
    const completionTokens = tokens.completion_tokens || tokens.output_tokens || 0;

    let inserted = false;
    let remoteAttempted = false;
    let outboxPayload = null;

    if (remoteConfigured()) {
      remoteAttempted = true;
      const dedupeKey = usageDedupeKey(entry, promptTokens, completionTokens);
      const dateKey = getLocalDateKey(entry.timestamp);
      const delta = aggregateEntryToDay({}, { ...entry, tokens, cost: entry.cost || 0 });
      outboxPayload = {
        entity: "usageHistory", op: "record_usage", rowKey: dedupeKey,
        payload: { entry: { ...entry, tokens }, promptTokens, completionTokens, dedupeKey, dateKey, delta },
      };
      try {
        const res = await saveRequestUsageRemote(entry, promptTokens, completionTokens, dedupeKey, dateKey, delta);
        if (res && res.inserted !== false) {
          pushToRing(entry);
          scheduleStatsEvent("update", 250);
          await mirrorUsageSqlite(entry, promptTokens, completionTokens, tokens);
        }
        return;
      } catch (e) {
        markBackendError("usageHistory", isPostgresEnabled() ? "postgres" : "supabase", e);
      }
    }

    // All 3 writes (history insert, daily upsert, lifetime counter) in ONE transaction.
    // better-sqlite3 is sync → no JS yield mid-transaction → no race in same process.
    db.transaction(() => {
      const existing = db.get(
        `SELECT id, endpoint FROM usageHistory
         WHERE timestamp = ?
           AND COALESCE(provider, '') = COALESCE(?, '')
           AND COALESCE(model, '') = COALESCE(?, '')
           AND COALESCE(connectionId, '') = COALESCE(?, '')
           AND COALESCE(apiKey, '') = COALESCE(?, '')
           AND promptTokens = ?
           AND completionTokens = ?
         ORDER BY id DESC LIMIT 1`,
        [
          entry.timestamp, entry.provider || null, entry.model || null,
          entry.connectionId || null, entry.apiKey || null,
          promptTokens, completionTokens,
        ]
      );

      if (existing) {
        if (!existing.endpoint && entry.endpoint) {
          db.run(`UPDATE usageHistory SET endpoint = ? WHERE id = ?`, [entry.endpoint, existing.id]);
        }
        return;
      }

      db.run(
        `INSERT INTO usageHistory(timestamp, provider, model, combo, connectionId, apiKey, endpoint, promptTokens, completionTokens, cost, status, tokens, meta, traceId) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          entry.timestamp, entry.provider || null, entry.model || null,
          getCurrentCombo(), entry.connectionId || null, entry.apiKey || null, entry.endpoint || null,
          promptTokens, completionTokens, entry.cost || 0, entry.status || "ok",
          stringifyJson(tokens), usageMetaJson(entry), entry.traceId || null,
        ]
      );

      const dateKey = getLocalDateKey(entry.timestamp);
      const row = db.get(`SELECT data FROM usageDaily WHERE dateKey = ?`, [dateKey]);
      const day = row ? parseJson(row.data, {}) : {
        requests: 0, promptTokens: 0, completionTokens: 0, cost: 0,
        byProvider: {}, byModel: {}, byCombo: {}, byAccount: {}, byApiKey: {}, byEndpoint: {},
      };
      aggregateEntryToDay(day, entry);
      db.run(`INSERT INTO usageDaily(dateKey, data) VALUES(?, ?) ON CONFLICT(dateKey) DO UPDATE SET data = excluded.data`, [dateKey, stringifyJson(day)]);

      // Atomic counter increment in same transaction
      const cur = db.get(`SELECT value FROM _meta WHERE key = 'totalRequestsLifetime'`);
      const next = (cur ? parseInt(cur.value, 10) : 0) + 1;
      db.run(`INSERT INTO _meta(key, value) VALUES('totalRequestsLifetime', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value`, [String(next)]);
      inserted = true;
    });

    if (remoteAttempted && outboxPayload) {
      await enqueueOutbox(outboxPayload).catch(() => {});
    }
    if (inserted) {
      pushToRing(entry);
      scheduleStatsEvent("update", 250);
    }
  } catch (e) {
    console.error("Failed to save usage stats:", e);
  }
}

/**
 * Forwarded usage for ONE connection since an ISO instant (specs/008 FR-011).
 * Uses the existing `idx_uh_conn` index; one aggregate per connection per request.
 *
 * @param {string} connectionId
 * @param {string} since ISO instant (budget period start)
 * @returns {Promise<{tokens: number, cost: number, requests: number}>}
 */
export async function readConnectionUsage(connectionId, since) {
  if (!connectionId) return { tokens: 0, cost: 0, requests: 0, costKnown: false };
  const successExpr = `CASE WHEN ${SUCCESS_ROW_SQL} THEN 1 ELSE 0 END`;
  const knownExpr = `CASE WHEN ${SUCCESS_ROW_SQL} AND (cost > 0 OR COALESCE(meta, '') LIKE '%"costKnown":true%') THEN 1 ELSE 0 END`;
  const pgSuccess = `CASE WHEN ("status" IS NULL OR (UPPER("status") NOT LIKE '%FAIL%' AND UPPER("status") NOT LIKE '%ERROR%' AND UPPER("status") NOT LIKE '%PENDING%')) THEN 1 ELSE 0 END`;
  const pgKnown = `CASE WHEN ("status" IS NULL OR (UPPER("status") NOT LIKE '%FAIL%' AND UPPER("status") NOT LIKE '%ERROR%' AND UPPER("status") NOT LIKE '%PENDING%')) AND (cost > 0 OR COALESCE("meta"::text, '') LIKE '%"costKnown":true%') THEN 1 ELSE 0 END`;
  if (isPostgresEnabled()) {
    try {
      const res = await pgQuery(
        `SELECT COALESCE(SUM(${pgSuccess}), 0)::int AS requests,
                COALESCE(SUM(CASE WHEN ("status" IS NULL OR (UPPER("status") NOT LIKE '%FAIL%' AND UPPER("status") NOT LIKE '%ERROR%' AND UPPER("status") NOT LIKE '%PENDING%')) THEN COALESCE("promptTokens", 0) + COALESCE("completionTokens", 0) ELSE 0 END), 0) AS tokens,
                COALESCE(SUM(CASE WHEN ("status" IS NULL OR (UPPER("status") NOT LIKE '%FAIL%' AND UPPER("status") NOT LIKE '%ERROR%' AND UPPER("status") NOT LIKE '%PENDING%')) THEN cost ELSE 0 END), 0) AS cost,
                COALESCE(SUM(${pgKnown}), 0)::int AS known_rows
           FROM "usageHistory" WHERE "connectionId" = $1 AND timestamp >= $2::timestamptz`,
        [connectionId, since]
      );
      if (res?.rows?.[0]) {
        const requests = Number(res.rows[0].requests || 0);
        return {
          requests,
          tokens: Number(res.rows[0].tokens || 0),
          cost: Number(res.rows[0].cost || 0),
          costKnown: requests > 0 && Number(res.rows[0].known_rows || 0) > 0,
        };
      }
    } catch {
      // fall through to SQLite
    }
  }
  if (remoteConfigured() && supabaseEnabled()) {
    try {
      const rows = await supaGetAll("usageHistory", `select=status,prompt_tokens,completion_tokens,cost,meta&connection_id=eq.${encodeURIComponent(connectionId)}&timestamp=gte.${encodeURIComponent(since)}`);
      let requests = 0, tokensSum = 0, costSum = 0, knownRows = 0;
      for (const r of rows) {
        const st = r.status == null ? "" : String(r.status).toUpperCase();
        const ok = !(st.includes("FAIL") || st.includes("ERROR") || st.includes("PENDING"));
        if (!ok) continue;
        requests++;
        tokensSum += Number(r.prompt_tokens || 0) + Number(r.completion_tokens || 0);
        costSum += Number(r.cost || 0);
        const meta = typeof r.meta === "string" ? r.meta : JSON.stringify(r.meta || {});
        if (Number(r.cost || 0) > 0 || meta.includes('"costKnown":true')) knownRows++;
      }
      return { requests, tokens: tokensSum, cost: costSum, costKnown: requests > 0 && knownRows > 0 };
    } catch { /* fall through */ }
  }
  const db = await getAdapter();
  const row = db.get(
    `SELECT COALESCE(SUM(${successExpr}), 0) AS requests,
            COALESCE(SUM(CASE WHEN ${SUCCESS_ROW_SQL} THEN COALESCE(promptTokens, 0) + COALESCE(completionTokens, 0) ELSE 0 END), 0) AS tokens,
            COALESCE(SUM(CASE WHEN ${SUCCESS_ROW_SQL} THEN cost ELSE 0 END), 0) AS cost,
            COALESCE(SUM(${knownExpr}), 0) AS known_rows
       FROM usageHistory
      WHERE connectionId = ? AND timestamp >= ?`,
    [connectionId, since],
  );
  const requests = Number(row?.requests || 0);
  return {
    requests,
    tokens: Number(row?.tokens || 0),
    cost: Number(row?.cost || 0),
    costKnown: requests > 0 && Number(row?.known_rows || 0) > 0,
  };
}

/**
 * ISO instant of the most recent SUCCESSFUL request on a connection, or null.
 * Used to retire a quota wall that has already reset (spec FR-004).
 */
export async function getConnectionLastSuccessAt(connectionId) {
  if (!connectionId) return null;
  if (isPostgresEnabled()) {
    try {
      const res = await pgQuery(
        `SELECT MAX(timestamp) AS ts FROM "usageHistory"
          WHERE "connectionId" = $1
            AND (status IS NULL OR (status NOT LIKE '%FAIL%' AND status NOT LIKE '%ERROR%' AND UPPER(status) NOT LIKE '%CACHE_DIAG%'))`,
        [connectionId]
      );
      if (res?.rows?.[0]) return res.rows[0].ts || null;
    } catch {
      // fall through
    }
  }
  if (remoteConfigured() && supabaseEnabled()) {
    try {
      const rows = await supaGet("usageHistory", `select=timestamp,status&connection_id=eq.${encodeURIComponent(connectionId)}&order=timestamp.desc&limit=5000`);
      for (const r of rows || []) {
        const st = r.status == null ? "" : String(r.status).toUpperCase();
        if (!(st.includes("FAIL") || st.includes("ERROR") || st.includes("CACHE_DIAG"))) return r.timestamp || null;
      }
    } catch { /* fall through */ }
  }
  const db = await getAdapter();
  const row = db.get(
    `SELECT MAX(timestamp) AS ts FROM usageHistory
      WHERE connectionId = ?
        AND (status IS NULL OR (status NOT LIKE '%FAIL%' AND status NOT LIKE '%ERROR%' AND UPPER(status) NOT LIKE '%CACHE_DIAG%'))`,
    [connectionId],
  );
  return row?.ts || null;
}

export async function getUsageHistory(filter = {}) {
  if (remoteConfigured() && supabaseEnabled() && !isPostgresEnabled()) {
    try {
      const qs = ["select=timestamp,provider,model,connection_id,api_key,endpoint,cost,status,tokens,trace_id", "order=id.asc"];
      if (filter.provider) qs.push(`provider=eq.${encodeURIComponent(filter.provider)}`);
      if (filter.model) qs.push(`model=eq.${encodeURIComponent(filter.model)}`);
      if (filter.startDate) qs.push(`timestamp=gte.${encodeURIComponent(new Date(filter.startDate).toISOString())}`);
      if (filter.endDate) qs.push(`timestamp=lte.${encodeURIComponent(new Date(filter.endDate).toISOString())}`);
      const rows = await supaGetAll("usageHistory", qs.join("&"));
      return rows.map((r) => ({
        timestamp: r.timestamp, provider: r.provider, model: r.model, connectionId: r.connectionId ?? r.connection_id,
        apiKeyMasked: maskApiKey(r.apiKey ?? r.api_key), endpoint: r.endpoint, cost: r.cost, status: r.status, tokens: parseJson(r.tokens, {}), traceId: r.traceId ?? r.trace_id,
      }));
    } catch { /* fall through */ }
  }
  const db = await getAdapter();
  const conds = [];
  const params = [];

  if (filter.provider) { conds.push("provider = ?"); params.push(filter.provider); }
  if (filter.model) { conds.push("model = ?"); params.push(filter.model); }
  if (filter.startDate) { conds.push("timestamp >= ?"); params.push(new Date(filter.startDate).toISOString()); }
  if (filter.endDate) { conds.push("timestamp <= ?"); params.push(new Date(filter.endDate).toISOString()); }

  const where = conds.length ? `WHERE ${conds.join(" AND ")}` : "";
  const rows = db.all(`SELECT timestamp, provider, model, connectionId, apiKey, endpoint, cost, status, tokens, traceId FROM usageHistory ${where} ORDER BY id ASC`, params);

  return rows.map((r) => ({
    timestamp: r.timestamp, provider: r.provider, model: r.model,
    connectionId: r.connectionId, apiKeyMasked: maskApiKey(r.apiKey), endpoint: r.endpoint,
    cost: r.cost, status: r.status, tokens: parseJson(r.tokens, {}),
    traceId: r.traceId || null,
  }));
}

function loadDaysInRange(adapter, maxDays) {
  if (maxDays == null) {
    return adapter.all(`SELECT dateKey, data FROM usageDaily ORDER BY dateKey ASC`);
  }
  const today = new Date();
  const cutoff = new Date(today.getFullYear(), today.getMonth(), today.getDate() - maxDays + 1);
  const cutoffKey = `${cutoff.getFullYear()}-${String(cutoff.getMonth() + 1).padStart(2, "0")}-${String(cutoff.getDate()).padStart(2, "0")}`;
  return adapter.all(`SELECT dateKey, data FROM usageDaily WHERE dateKey >= ? ORDER BY dateKey ASC`, [cutoffKey]);
}

export async function getUsageStats(period = "all") {
  const db = await getAdapter();

  const [{ getProviderConnections }, { getApiKeys }, { getProviderNodes }] = await Promise.all([
    import("./connectionsRepo.js"),
    import("./apiKeysRepo.js"),
    import("./nodesRepo.js"),
  ]);

  let allConnections = [];
  try { allConnections = await getProviderConnections(); } catch {}
  const connectionMap = {};
  for (const c of allConnections) connectionMap[c.id] = c.name || c.email || c.id;

  const providerNodeNameMap = {};
  try {
    const nodes = await getProviderNodes();
    for (const n of nodes) if (n.id && n.name) providerNodeNameMap[n.id] = n.name;
  } catch {}

  let allApiKeys = [];
  try { allApiKeys = await getApiKeys(); } catch {}
  const apiKeyMap = {};
  for (const k of allApiKeys) {
    if (k.key) apiKeyMap[k.key.trim()] = { name: k.name, id: k.id, createdAt: k.createdAt };
  }

  // recentRequests from live history (last 100 entries enough for 20 deduped)
  const recentRows = db.all(`SELECT timestamp, provider, model, tokens, status FROM usageHistory ORDER BY id DESC LIMIT 100`);
  const seen = new Set();
  const recentRequests = recentRows
    .map((r) => {
      const t = parseJson(r.tokens, {}) || {};
      return {
        timestamp: r.timestamp, model: r.model, provider: r.provider || "",
        promptTokens: t.prompt_tokens || t.input_tokens || 0,
        completionTokens: t.completion_tokens || t.output_tokens || 0,
        cachedTokens: t.cached_tokens || t.cache_read_input_tokens || 0,
        cacheCreationTokens: t.cache_creation_input_tokens || 0,
        status: r.status || "ok",
      };
    })
    .filter((e) => {
      const isFailed = typeof e.status === "string" && /fail|error/i.test(e.status);
      if (!isFailed && e.promptTokens === 0 && e.completionTokens === 0) return false;
      const minute = e.timestamp ? e.timestamp.slice(0, 16) : "";
      const key = `${e.model}|${e.provider}|${e.promptTokens}|${e.completionTokens}|${e.status}|${minute}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .slice(0, 20);

  const stats = {
    totalRequests: 0,
    totalPromptTokens: 0, totalCompletionTokens: 0, totalCachedTokens: 0, totalCacheCreationTokens: 0, totalCost: 0,
    byProvider: {}, byModel: {}, byCombo: {}, byAccount: {}, byApiKey: {}, byEndpoint: {}, byAgent: {},
    last10Minutes: [],
    pending: pendingRequests,
    activeRequests: [],
    recentRequests,
    errorProvider: (Date.now() - lastErrorProvider.ts < 10000) ? lastErrorProvider.provider : "",
  };

  // Active requests
  for (const [connectionId, models] of Object.entries(pendingRequests.byAccount)) {
    for (const [modelKey, count] of Object.entries(models)) {
      if (count > 0) {
        const accountName = connectionMap[connectionId] || `Account ${connectionId.slice(0, 8)}...`;
        const match = modelKey.match(/^(.*) \((.*)\)$/);
        stats.activeRequests.push({
          model: match ? match[1] : modelKey,
          provider: match ? match[2] : "unknown",
          account: accountName, count,
        });
      }
    }
  }

  // last10Minutes — query 10min window
  const now = new Date();
  const currentMinuteStart = new Date(Math.floor(now.getTime() / 60000) * 60000);
  const tenMinutesAgo = new Date(currentMinuteStart.getTime() - 9 * 60 * 1000);
  const bucketMap = {};
  for (let i = 0; i < 10; i++) {
    const ts = currentMinuteStart.getTime() - (9 - i) * 60 * 1000;
    bucketMap[ts] = { requests: 0, promptTokens: 0, completionTokens: 0, cost: 0 };
    stats.last10Minutes.push(bucketMap[ts]);
  }
  const recent10 = db.all(
    `SELECT timestamp, promptTokens, completionTokens, cost FROM usageHistory WHERE timestamp >= ? AND timestamp <= ?`,
    [tenMinutesAgo.toISOString(), now.toISOString()]
  );
  for (const r of recent10) {
    const tt = new Date(r.timestamp).getTime();
    const minuteStart = Math.floor(tt / 60000) * 60000;
    if (bucketMap[minuteStart]) {
      bucketMap[minuteStart].requests++;
      bucketMap[minuteStart].promptTokens += r.promptTokens || 0;
      bucketMap[minuteStart].completionTokens += r.completionTokens || 0;
      bucketMap[minuteStart].cost += r.cost || 0;
    }
  }

  const useDailySummary = period !== "24h" && period !== "today";

  if (useDailySummary) {
    const periodDays = { "7d": 7, "30d": 30, "60d": 60 };
    const maxDays = periodDays[period] || null;
    const dayRows = loadDaysInRange(db, maxDays);

    for (const dr of dayRows) {
      const dateKey = dr.dateKey;
      const day = parseJson(dr.data, {});
      stats.totalPromptTokens += day.promptTokens || 0;
      stats.totalCompletionTokens += day.completionTokens || 0;
      stats.totalCachedTokens += day.cachedTokens || 0;
      stats.totalCacheCreationTokens += day.cacheCreationTokens || 0;
      stats.totalCost += day.cost || 0;

      for (const [prov, p] of Object.entries(day.byProvider || {})) {
        if (!stats.byProvider[prov]) stats.byProvider[prov] = { requests: 0, promptTokens: 0, completionTokens: 0, cachedTokens: 0, cacheCreationTokens: 0, cost: 0 };
        stats.byProvider[prov].requests += p.requests || 0;
        stats.byProvider[prov].promptTokens += p.promptTokens || 0;
        stats.byProvider[prov].completionTokens += p.completionTokens || 0;
        stats.byProvider[prov].cachedTokens += p.cachedTokens || 0;
        stats.byProvider[prov].cacheCreationTokens += p.cacheCreationTokens || 0;
        stats.byProvider[prov].cost += p.cost || 0;
      }

      for (const [mk, m] of Object.entries(day.byModel || {})) {
        const rawModel = m.rawModel || mk.split("|")[0];
        const provider = m.provider || mk.split("|")[1] || "";
        const statsKey = provider ? `${rawModel} (${provider})` : rawModel;
        const providerDisplayName = providerNodeNameMap[provider] || provider;
        if (!stats.byModel[statsKey]) {
          stats.byModel[statsKey] = { requests: 0, promptTokens: 0, completionTokens: 0, cachedTokens: 0, cacheCreationTokens: 0, cost: 0, rawModel, provider: providerDisplayName, lastUsed: dateKey };
        }
        stats.byModel[statsKey].requests += m.requests || 0;
        stats.byModel[statsKey].promptTokens += m.promptTokens || 0;
        stats.byModel[statsKey].completionTokens += m.completionTokens || 0;
        stats.byModel[statsKey].cachedTokens += m.cachedTokens || 0;
        stats.byModel[statsKey].cacheCreationTokens += m.cacheCreationTokens || 0;
        stats.byModel[statsKey].cost += m.cost || 0;
        if (dateKey > (stats.byModel[statsKey].lastUsed || "")) stats.byModel[statsKey].lastUsed = dateKey;
      }

      for (const [ak, a] of Object.entries(day.byAgent || {})) {
        stats.byAgent[ak] ||= { requests: 0, promptTokens: 0, completionTokens: 0, cachedTokens: 0, cacheCreationTokens: 0, cost: 0, rig: a.rig, seat: a.seat, lastUsed: dateKey };
        stats.byAgent[ak].requests += a.requests || 0;
        stats.byAgent[ak].promptTokens += a.promptTokens || 0;
        stats.byAgent[ak].completionTokens += a.completionTokens || 0;
        stats.byAgent[ak].cachedTokens += a.cachedTokens || 0;
        stats.byAgent[ak].cacheCreationTokens += a.cacheCreationTokens || 0;
        stats.byAgent[ak].cost += a.cost || 0;
        if (dateKey > (stats.byAgent[ak].lastUsed || "")) stats.byAgent[ak].lastUsed = dateKey;
      }

      for (const [ck, c] of Object.entries(day.byCombo || {})) {
        if (!stats.byCombo[ck]) stats.byCombo[ck] = { requests: 0, promptTokens: 0, completionTokens: 0, cachedTokens: 0, cacheCreationTokens: 0, cost: 0, rawModel: ck, provider: "combo", lastUsed: dateKey };
        stats.byCombo[ck].requests += c.requests || 0;
        stats.byCombo[ck].promptTokens += c.promptTokens || 0;
        stats.byCombo[ck].completionTokens += c.completionTokens || 0;
        stats.byCombo[ck].cachedTokens += c.cachedTokens || 0;
        stats.byCombo[ck].cacheCreationTokens += c.cacheCreationTokens || 0;
        stats.byCombo[ck].cost += c.cost || 0;
        if (dateKey > (stats.byCombo[ck].lastUsed || "")) stats.byCombo[ck].lastUsed = dateKey;
      }

      for (const [connId, a] of Object.entries(day.byAccount || {})) {
        const accountName = connectionMap[connId] || `Account ${connId.slice(0, 8)}...`;
        const rawModel = a.rawModel || "";
        const provider = a.provider || "";
        const providerDisplayName = providerNodeNameMap[provider] || provider;
        const accountKey = `${rawModel} (${provider} - ${accountName})`;
        if (!stats.byAccount[accountKey]) {
          stats.byAccount[accountKey] = { requests: 0, promptTokens: 0, completionTokens: 0, cachedTokens: 0, cacheCreationTokens: 0, cost: 0, rawModel, provider: providerDisplayName, connectionId: connId, accountName, lastUsed: dateKey };
        }
        stats.byAccount[accountKey].requests += a.requests || 0;
        stats.byAccount[accountKey].promptTokens += a.promptTokens || 0;
        stats.byAccount[accountKey].completionTokens += a.completionTokens || 0;
        stats.byAccount[accountKey].cachedTokens += a.cachedTokens || 0;
        stats.byAccount[accountKey].cacheCreationTokens += a.cacheCreationTokens || 0;
        stats.byAccount[accountKey].cost += a.cost || 0;
        if (dateKey > (stats.byAccount[accountKey].lastUsed || "")) stats.byAccount[accountKey].lastUsed = dateKey;
      }

      for (const [akKey, ak] of Object.entries(day.byApiKey || {})) {
        const rawModel = ak.rawModel || "";
        const provider = ak.provider || "";
        const providerDisplayName = providerNodeNameMap[provider] || provider;
        const apiKeyVal = ak.apiKey ? ak.apiKey.trim() : null;
        const keyInfo = apiKeyVal ? apiKeyMap[apiKeyVal] : null;
        const apiKeyMasked = maskApiKey(apiKeyVal);
        const keyName = keyInfo?.name || (apiKeyVal ? (apiKeyMasked || apiKeyVal.slice(0, 8) + "...") : "Local (No API Key)");
        const apiKeyKey = apiKeyMasked || "local-no-key";
        if (!stats.byApiKey[akKey]) {
          stats.byApiKey[akKey] = { requests: 0, promptTokens: 0, completionTokens: 0, cachedTokens: 0, cacheCreationTokens: 0, cost: 0, rawModel, provider: providerDisplayName, apiKeyMasked, keyName, apiKeyKey, lastUsed: dateKey };
        }
        stats.byApiKey[akKey].requests += ak.requests || 0;
        stats.byApiKey[akKey].promptTokens += ak.promptTokens || 0;
        stats.byApiKey[akKey].completionTokens += ak.completionTokens || 0;
        stats.byApiKey[akKey].cachedTokens += ak.cachedTokens || 0;
        stats.byApiKey[akKey].cacheCreationTokens += ak.cacheCreationTokens || 0;
        stats.byApiKey[akKey].cost += ak.cost || 0;
        if (dateKey > (stats.byApiKey[akKey].lastUsed || "")) stats.byApiKey[akKey].lastUsed = dateKey;
      }

      for (const [epKey, ep] of Object.entries(day.byEndpoint || {})) {
        const endpoint = ep.endpoint || epKey.split("|")[0] || "Unknown";
        const rawModel = ep.rawModel || "";
        const provider = ep.provider || "";
        const providerDisplayName = providerNodeNameMap[provider] || provider;
        if (!stats.byEndpoint[epKey]) {
          stats.byEndpoint[epKey] = { requests: 0, promptTokens: 0, completionTokens: 0, cachedTokens: 0, cacheCreationTokens: 0, cost: 0, endpoint, rawModel, provider: providerDisplayName, lastUsed: dateKey };
        }
        stats.byEndpoint[epKey].requests += ep.requests || 0;
        stats.byEndpoint[epKey].promptTokens += ep.promptTokens || 0;
        stats.byEndpoint[epKey].completionTokens += ep.completionTokens || 0;
        stats.byEndpoint[epKey].cachedTokens += ep.cachedTokens || 0;
        stats.byEndpoint[epKey].cacheCreationTokens += ep.cacheCreationTokens || 0;
        stats.byEndpoint[epKey].cost += ep.cost || 0;
        if (dateKey > (stats.byEndpoint[epKey].lastUsed || "")) stats.byEndpoint[epKey].lastUsed = dateKey;
      }
    }

    // Overlay precise lastUsed timestamps from history.
    // ponytail: overlay scans only a recent window; entries older than that keep
    // day-level lastUsed from usageDaily. Upgrade to a materialized per-key
    // MAX(timestamp) table if exact old timestamps ever matter.
    const OVERLAY_WINDOW_MS = 2 * 86400000;
    const overlayCutoff = Math.max(
      maxDays ? Date.now() - maxDays * 86400000 : 0,
      Date.now() - OVERLAY_WINDOW_MS
    );
    const histRows = db.all(
      `SELECT timestamp, provider, model, connectionId, apiKey, endpoint FROM usageHistory WHERE timestamp >= ?`,
      [new Date(overlayCutoff).toISOString()]
    );
    for (const e of histRows) {
      const ts = e.timestamp;
      const modelKey = e.provider ? `${e.model} (${e.provider})` : e.model;
      if (stats.byModel[modelKey] && new Date(ts) > new Date(stats.byModel[modelKey].lastUsed)) stats.byModel[modelKey].lastUsed = ts;

      if (e.connectionId) {
        const accountName = connectionMap[e.connectionId] || `Account ${e.connectionId.slice(0, 8)}...`;
        const accountKey = `${e.model} (${e.provider} - ${accountName})`;
        if (stats.byAccount[accountKey] && new Date(ts) > new Date(stats.byAccount[accountKey].lastUsed)) stats.byAccount[accountKey].lastUsed = ts;
      }

      const apiKeyKey = (e.apiKey && typeof e.apiKey === "string")
        ? `${e.apiKey}|${e.model}|${e.provider || "unknown"}`
        : "local-no-key";
      if (stats.byApiKey[apiKeyKey] && new Date(ts) > new Date(stats.byApiKey[apiKeyKey].lastUsed)) stats.byApiKey[apiKeyKey].lastUsed = ts;

      const endpoint = e.endpoint || "Unknown";
      const endpointKey = `${endpoint}|${e.model}|${e.provider || "unknown"}`;
      if (stats.byEndpoint[endpointKey] && new Date(ts) > new Date(stats.byEndpoint[endpointKey].lastUsed)) stats.byEndpoint[endpointKey].lastUsed = ts;
    }
  } else {
    // 24h / today: live history
    let cutoff;
    if (period === "today") {
      const startOfDay = new Date();
      startOfDay.setHours(0, 0, 0, 0);
      cutoff = startOfDay.toISOString();
    } else {
      cutoff = new Date(Date.now() - PERIOD_MS["24h"]).toISOString();
    }
    const filtered = db.all(
      `SELECT timestamp, provider, model, combo, connectionId, apiKey, endpoint, promptTokens, completionTokens, cost, tokens FROM usageHistory WHERE timestamp >= ? AND (status IS NULL OR (status NOT LIKE '%FAIL%' AND status NOT LIKE '%ERROR%' AND UPPER(status) NOT LIKE '%CACHE_DIAG%'))`,
      [cutoff]
    );

    for (const r of filtered) {
      const tokens = parseJson(r.tokens, {}) || {};
      const promptTokens = tokens.prompt_tokens || tokens.input_tokens || r.promptTokens || 0;
      const completionTokens = tokens.completion_tokens || tokens.output_tokens || r.completionTokens || 0;
      const cachedTokens = tokens.cached_tokens || tokens.cache_read_input_tokens || 0;
      const cacheCreationTokens = tokens.cache_creation_input_tokens || 0;
      const entryCost = r.cost || 0;
      const providerDisplayName = providerNodeNameMap[r.provider] || r.provider;

      stats.totalPromptTokens += promptTokens;
      stats.totalCompletionTokens += completionTokens;
      stats.totalCachedTokens += cachedTokens;
      stats.totalCacheCreationTokens += cacheCreationTokens;
      stats.totalCost += entryCost;

      if (!stats.byProvider[r.provider]) stats.byProvider[r.provider] = { requests: 0, promptTokens: 0, completionTokens: 0, cachedTokens: 0, cacheCreationTokens: 0, cost: 0 };
      stats.byProvider[r.provider].requests++;
      stats.byProvider[r.provider].promptTokens += promptTokens;
      stats.byProvider[r.provider].completionTokens += completionTokens;
      stats.byProvider[r.provider].cachedTokens += cachedTokens;
      stats.byProvider[r.provider].cacheCreationTokens += cacheCreationTokens;
      stats.byProvider[r.provider].cost += entryCost;

      const modelKey = r.provider ? `${r.model} (${r.provider})` : r.model;
      if (!stats.byModel[modelKey]) {
        stats.byModel[modelKey] = { requests: 0, promptTokens: 0, completionTokens: 0, cachedTokens: 0, cacheCreationTokens: 0, cost: 0, rawModel: r.model, provider: providerDisplayName, lastUsed: r.timestamp };
      }
      stats.byModel[modelKey].requests++;
      stats.byModel[modelKey].promptTokens += promptTokens;
      stats.byModel[modelKey].completionTokens += completionTokens;
      stats.byModel[modelKey].cachedTokens += cachedTokens;
      stats.byModel[modelKey].cacheCreationTokens += cacheCreationTokens;
      stats.byModel[modelKey].cost += entryCost;
      if (new Date(r.timestamp) > new Date(stats.byModel[modelKey].lastUsed)) stats.byModel[modelKey].lastUsed = r.timestamp;

      if (r.combo) {
        if (!stats.byCombo[r.combo]) {
          stats.byCombo[r.combo] = { requests: 0, promptTokens: 0, completionTokens: 0, cachedTokens: 0, cacheCreationTokens: 0, cost: 0, rawModel: r.combo, provider: "combo", lastUsed: r.timestamp };
        }
        stats.byCombo[r.combo].requests++;
        stats.byCombo[r.combo].promptTokens += promptTokens;
        stats.byCombo[r.combo].completionTokens += completionTokens;
        stats.byCombo[r.combo].cachedTokens += cachedTokens;
        stats.byCombo[r.combo].cacheCreationTokens += cacheCreationTokens;
        stats.byCombo[r.combo].cost += entryCost;
        if (new Date(r.timestamp) > new Date(stats.byCombo[r.combo].lastUsed)) stats.byCombo[r.combo].lastUsed = r.timestamp;
      }

      if (r.connectionId) {
        const accountName = connectionMap[r.connectionId] || `Account ${r.connectionId.slice(0, 8)}...`;
        const accountKey = `${r.model} (${r.provider} - ${accountName})`;
        if (!stats.byAccount[accountKey]) {
          stats.byAccount[accountKey] = { requests: 0, promptTokens: 0, completionTokens: 0, cachedTokens: 0, cacheCreationTokens: 0, cost: 0, rawModel: r.model, provider: providerDisplayName, connectionId: r.connectionId, accountName, lastUsed: r.timestamp };
        }
        stats.byAccount[accountKey].requests++;
        stats.byAccount[accountKey].promptTokens += promptTokens;
        stats.byAccount[accountKey].completionTokens += completionTokens;
        stats.byAccount[accountKey].cachedTokens += cachedTokens;
        stats.byAccount[accountKey].cacheCreationTokens += cacheCreationTokens;
        stats.byAccount[accountKey].cost += entryCost;
        if (new Date(r.timestamp) > new Date(stats.byAccount[accountKey].lastUsed)) stats.byAccount[accountKey].lastUsed = r.timestamp;
      }

      if (r.apiKey && typeof r.apiKey === "string") {
        const apiKeyVal = r.apiKey.trim();
        const keyInfo = apiKeyMap[apiKeyVal];
        const apiKeyMasked = maskApiKey(apiKeyVal);
        const keyName = keyInfo?.name || apiKeyMasked || r.apiKey.slice(0, 8) + "...";
        // Key by masked api key for privacy in stats keys
        const akKey = `${apiKeyMasked}|${r.model}|${r.provider || "unknown"}`;
        if (!stats.byApiKey[akKey]) {
          stats.byApiKey[akKey] = { requests: 0, promptTokens: 0, completionTokens: 0, cachedTokens: 0, cacheCreationTokens: 0, cost: 0, rawModel: r.model, provider: providerDisplayName, apiKeyMasked, keyName, apiKeyKey: apiKeyMasked, lastUsed: r.timestamp };
        }
        const ake = stats.byApiKey[akKey];
        ake.requests++; ake.promptTokens += promptTokens; ake.completionTokens += completionTokens; ake.cachedTokens += cachedTokens; ake.cacheCreationTokens += cacheCreationTokens; ake.cost += entryCost;
        if (new Date(r.timestamp) > new Date(ake.lastUsed)) ake.lastUsed = r.timestamp;
      } else {
        if (!stats.byApiKey["local-no-key"]) {
          stats.byApiKey["local-no-key"] = { requests: 0, promptTokens: 0, completionTokens: 0, cachedTokens: 0, cacheCreationTokens: 0, cost: 0, rawModel: r.model, provider: providerDisplayName, apiKeyMasked: null, keyName: "Local (No API Key)", apiKeyKey: "local-no-key", lastUsed: r.timestamp };
        }
        const ake = stats.byApiKey["local-no-key"];
        ake.requests++; ake.promptTokens += promptTokens; ake.completionTokens += completionTokens; ake.cachedTokens += cachedTokens; ake.cacheCreationTokens += cacheCreationTokens; ake.cost += entryCost;
        if (new Date(r.timestamp) > new Date(ake.lastUsed)) ake.lastUsed = r.timestamp;
      }

      const endpoint = r.endpoint || "Unknown";
      const epKey = `${endpoint}|${r.model}|${r.provider || "unknown"}`;
      if (!stats.byEndpoint[epKey]) {
        stats.byEndpoint[epKey] = { requests: 0, promptTokens: 0, completionTokens: 0, cachedTokens: 0, cacheCreationTokens: 0, cost: 0, endpoint, rawModel: r.model, provider: providerDisplayName, lastUsed: r.timestamp };
      }
      const epe = stats.byEndpoint[epKey];
      epe.requests++; epe.promptTokens += promptTokens; epe.completionTokens += completionTokens; epe.cachedTokens += cachedTokens; epe.cacheCreationTokens += cacheCreationTokens; epe.cost += entryCost;
      if (new Date(r.timestamp) > new Date(epe.lastUsed)) epe.lastUsed = r.timestamp;
    }
  }

  stats.totalRequests = Object.values(stats.byProvider).reduce((sum, p) => sum + (p.requests || 0), 0);

  // Day-session stats for Live Queue (throughput, done, failed over full local calendar day)
  try {
    const startOfDay = new Date();
    startOfDay.setHours(0, 0, 0, 0);
    const dayCutoff = startOfDay.toISOString();
    const dayRows = db.all(
      `SELECT status FROM usageHistory WHERE timestamp >= ? AND status NOT LIKE '%PENDING%' AND UPPER(status) NOT LIKE '%CACHE_DIAG%'`,
      [dayCutoff]
    );
    let done = 0;
    let failed = 0;
    for (const r of dayRows) {
      const s = (r.status || "").toLowerCase();
      if (s.includes("fail") || s.includes("error")) {
        failed++;
      } else {
        done++;
      }
    }
    const elapsedMinutes = Math.max(1, (Date.now() - startOfDay.getTime()) / 60000);
    const throughput = Math.round((done + failed) / elapsedMinutes);
    stats.today = { done, failed, throughput, total: done + failed };
  } catch {
    stats.today = { done: 0, failed: 0, throughput: 0, total: 0 };
  }

  await attachPromptCacheSavings(stats);
  return stats;
}

async function attachPromptCacheSavings(stats) {
  try {
    const { getPricingForModel } = await import("./pricingRepo.js");
    let threshold = 0.10;
    try {
      const { getSettings } = await import("./settingsRepo.js");
      const settings = await getSettings();
      if (Number.isFinite(Number(settings?.promptCacheHitRateWarnThreshold))) {
        threshold = Number(settings.promptCacheHitRateWarnThreshold);
      }
    } catch {}
    const pricingCache = new Map();
    const getPricing = async (provider, model) => {
      const k = `${provider || ""}|${model || ""}`;
      if (pricingCache.has(k)) return pricingCache.get(k);
      let p = null;
      try {
        p = model ? await getPricingForModel(provider || "", model) : null;
      } catch { p = null; }
      pricingCache.set(k, p);
      return p;
    };

    const computeSavings = async (provider, model, cachedTokens, cacheCreationTokens) => {
      const cached = Number(cachedTokens) || 0;
      const created = Number(cacheCreationTokens) || 0;
      if (cached <= 0 && created <= 0) return 0;
      const pricing = await getPricing(provider, model);
      if (!pricing) return 0;
      const inputRate = Number(pricing.input) || 0;
      if (inputRate <= 0) return 0;
      const cachedRate = pricing.cached !== undefined ? Number(pricing.cached) : inputRate;
      const writeRate = pricing.cache_creation !== undefined ? Number(pricing.cache_creation) : inputRate;
      const savings = ((cached * (inputRate - cachedRate)) - (created * Math.max(0, writeRate - inputRate))) / 1_000_000;
      return Number.isFinite(savings) ? savings : 0;
    };

    const computeRowAccounting = async (row) => {
      const pricing = await getPricing(row.provider, row.rawModel || row.model || "");
      const cachedTokens = Number(row.cachedTokens) || 0;
      const cacheCreationTokens = Number(row.cacheCreationTokens) || 0;
      const promptTokens = Number(row.promptTokens) || 0;
      const freshInputTokens = Math.max(0, promptTokens - cachedTokens - cacheCreationTokens);
      const inputRate = Number(pricing?.input) || 0;
      const cachedRate = pricing?.cached !== undefined ? Number(pricing.cached) : undefined;
      const writeRate = pricing?.cache_creation !== undefined ? Number(pricing.cache_creation) : undefined;
      const savings = computeCacheSavings({
        cachedTokens, cacheCreationTokens, inputRate, cachedRate, writeRate,
        cost: Number(row.cost) || 0,
      });
      // If no pricing entry exists the savings computation is a fallback estimate too.
      if (!pricing && (cachedTokens > 0 || cacheCreationTokens > 0)) savings.pricingFallback = true;
      row.promptCacheSavings = savings.net;
      row.savings = savings;
      row.hitRate = computeHitRate({ cachedTokens, cacheCreationTokens, freshInputTokens, threshold });
      row.cacheWriteTokens = cacheCreationTokens;
    };

    const providerTotals = {};
    const providerFlags = {};
    for (const m of Object.values(stats.byModel || {})) {
      await computeRowAccounting(m);
      const pKey = m.provider || "unknown";
      providerTotals[pKey] = (providerTotals[pKey] || 0) + (m.promptCacheSavings || 0);
      providerFlags[pKey] = providerFlags[pKey] || m.savings?.pricingFallback;
    }

    for (const [prov, p] of Object.entries(stats.byProvider || {})) {
      p.promptCacheSavings = providerTotals[prov] || 0;
      await computeRowAccounting(p);
      p.savings.pricingFallback = Boolean(providerFlags[prov]);
      p.promptCacheSavings = p.savings.net;
    }

    for (const dim of ["byAccount", "byApiKey", "byEndpoint", "byCombo"]) {
      for (const item of Object.values(stats[dim] || {})) {
        await computeRowAccounting(item);
      }
    }

    // Global scope.
    const globalFresh = Math.max(0, (stats.totalPromptTokens || 0) - (stats.totalCachedTokens || 0) - (stats.totalCacheCreationTokens || 0));
    let globalNet = 0;
    let globalFallback = false;
    for (const m of Object.values(stats.byModel || {})) {
      globalNet += m.promptCacheSavings || 0;
      globalFallback = globalFallback || Boolean(m.savings?.pricingFallback);
    }
    stats.savings = {
      net: Number.isFinite(globalNet) ? globalNet : 0,
      rate: 0,
      unamortized: (stats.totalCachedTokens > 0 || stats.totalCacheCreationTokens > 0) ? globalNet <= 0 : false,
      pricingFallback: globalFallback,
    };
    stats.savings.rate = (stats.totalCost > 0 && stats.savings.net > 0)
      ? Math.max(0, Math.min(1, stats.savings.net / stats.totalCost))
      : 0;
    stats.hitRate = computeHitRate({
      cachedTokens: stats.totalCachedTokens || 0,
      cacheCreationTokens: stats.totalCacheCreationTokens || 0,
      freshInputTokens: globalFresh,
      threshold,
    });

    stats.totalPromptCacheSavings = Object.values(stats.byModel || {}).reduce(
      (sum, m) => sum + (m.promptCacheSavings || 0),
      0
    );
  } catch {
    stats.totalPromptCacheSavings = 0;
  }
}

export async function getCacheDiagnostics(period = "24h") {
  try {
    const db = await getAdapter();
    let cutoff;
    if (period === "today") {
      const startOfDay = new Date(); startOfDay.setHours(0, 0, 0, 0);
      cutoff = startOfDay.toISOString();
    } else if (period === "7d" || period === "30d" || period === "60d") {
      const days = { "7d": 7, "30d": 30, "60d": 60 }[period] || 7;
      cutoff = new Date(Date.now() - days * 86400000).toISOString();
    } else if (period === "all") {
      cutoff = new Date(0).toISOString();
    } else {
      cutoff = new Date(Date.now() - PERIOD_MS["24h"]).toISOString();
    }
    const rows = db.all(`SELECT timestamp, provider, model, status, meta FROM usageHistory WHERE timestamp >= ? AND UPPER(status) LIKE '%CACHE_DIAG%' ORDER BY id DESC LIMIT 1000`, [cutoff]);
    const counts = {};
    const reasons = {};
    let total = 0;
    for (const r of rows) {
      const meta = parseJson(r.meta, {}) || {};
      const event = meta.event || "unknown";
      counts[event] = (counts[event] || 0) + 1;
      total++;
      const key = `${r.provider || "-"}|${r.model || "-"}|${event}`;
      reasons[key] = (reasons[key] || 0) + 1;
    }
    return { total, byEvent: counts, byProviderModelReason: reasons };
  } catch {
    return { total: 0, byEvent: {}, byProviderModelReason: {} };
  }
}

// Per-bucket breakdown for the line charts: { model|account|apiKey|endpoint: { [name]: { tokens, cost, requests } } }.
// Names are display labels only; raw API keys never leave the server (name or masked).
async function seriesNamers() {
  const connMap = await getConnectionMapCached();
  const keyNames = {};
  try {
    const { getApiKeys } = await import("./apiKeysRepo.js");
    for (const k of await getApiKeys()) if (k.key && k.name) keyNames[k.key.trim()] = k.name;
  } catch {}
  return {
    account: (id) => (id ? connMap[id] || `Account ${id.slice(0, 8)}...` : null),
    apiKey: (key) => (key ? keyNames[key.trim()] || maskApiKey(key) : "Local (No API Key)"),
  };
}

function addSeries(series, dim, name, tokens, cost, requests = 1, cached = 0) {
  if (!name) return;
  const m = ((series[dim] ||= {})[name] ||= { tokens: 0, cost: 0, requests: 0, cached: 0 });
  m.tokens += tokens; m.cost += cost; m.requests += requests; m.cached += cached;
}

function rowSeries(series, r, names, cachedOverride) {
  const tokens = (r.promptTokens || 0) + (r.completionTokens || 0), cost = r.cost || 0;
  const cached = cachedOverride !== undefined
    ? cachedOverride
    : ((() => { const tk = parseJson(r.tokens, {}) || {}; return tk.cached_tokens || tk.cache_read_input_tokens || 0; })());
  addSeries(series, "model", r.model || "unknown", tokens, cost, 1, cached);
  addSeries(series, "account", names.account(r.connectionId), tokens, cost, 1, cached);
  addSeries(series, "apiKey", names.apiKey(r.apiKey), tokens, cost, 1, cached);
  addSeries(series, "endpoint", r.endpoint || "Unknown", tokens, cost, 1, cached);
  const ag = parseJson(r.meta, {}).agent;
  if (ag) addSeries(series, "agent", agentLabel(ag.rig, ag.seat), tokens, cost, 1, cached);
}

const agentLabel = (rig, seat) => (seat && seat !== "-" ? `${rig || "-"} · ${seat}` : rig || "-");

function daySeries(dayData, names) {
  const series = {};
  const add = (dim, map, nameOf) => {
    for (const [k, m] of Object.entries(map || {})) {
      addSeries(series, dim, nameOf(k, m), (m.promptTokens || 0) + (m.completionTokens || 0), m.cost || 0, m.requests || 0, m.cachedTokens || 0);
    }
  };
  add("model", dayData?.byModel, (k, m) => m.rawModel || k.split("|")[0]);
  add("account", dayData?.byAccount, (k) => names.account(k));
  add("apiKey", dayData?.byApiKey, (k, m) => names.apiKey(m.apiKey ?? (k.startsWith("local-no-key|") ? null : k.split("|")[0])));
  add("endpoint", dayData?.byEndpoint, (k, m) => m.endpoint || k.split("|")[0]);
  add("agent", dayData?.byAgent, (k) => agentLabel(...k.split("|")));
  return series;
}

export async function getChartData(period = "7d") {
  const db = await getAdapter();
  const names = await seriesNamers();
  const now = Date.now();

  if (period === "today") {
    const bucketCount = 24;
    const bucketMs = 3600000;
    const startOfDay = new Date();
    startOfDay.setHours(0, 0, 0, 0);
    const startTime = startOfDay.getTime();
    const endTime = startTime + bucketCount * bucketMs;
    const labelFn = (ts) => new Date(ts).toLocaleTimeString("en-US", { hour: "2-digit", minute: "2-digit", hour12: false });
    const buckets = Array.from({ length: bucketCount }, (_, i) => ({ label: labelFn(startTime + i * bucketMs), tokens: 0, cachedTokens: 0, cost: 0, requests: 0, series: {} }));

    const rows = db.all(
      `SELECT timestamp, model, connectionId, apiKey, endpoint, promptTokens, completionTokens, cost, tokens, meta FROM usageHistory WHERE timestamp >= ?`,
      [new Date(startTime).toISOString()]
    );
    for (const r of rows) {
      const t = new Date(r.timestamp).getTime();
      if (t < startTime || t >= endTime) continue;
      const idx = Math.floor((t - startTime) / bucketMs);
      if (idx >= 0 && idx < bucketCount) {
        const tk = parseJson(r.tokens, {}) || {};
        const cached = tk.cached_tokens || tk.cache_read_input_tokens || 0;
        buckets[idx].tokens += (r.promptTokens || 0) + (r.completionTokens || 0);
        buckets[idx].cachedTokens += cached;
        buckets[idx].cost += r.cost || 0;
        buckets[idx].requests += 1;
        rowSeries(buckets[idx].series, r, names, cached);
      }
    }
    return buckets;
  }

  if (period === "24h") {
    const bucketCount = 24;
    const bucketMs = 3600000;
    const labelFn = (ts) => new Date(ts).toLocaleTimeString("en-US", { hour: "2-digit", minute: "2-digit", hour12: false });
    const startTime = now - bucketCount * bucketMs;
    const buckets = Array.from({ length: bucketCount }, (_, i) => ({ label: labelFn(startTime + i * bucketMs), tokens: 0, cachedTokens: 0, cost: 0, requests: 0, series: {} }));

    const rows = db.all(
      `SELECT timestamp, model, connectionId, apiKey, endpoint, promptTokens, completionTokens, cost, tokens, meta FROM usageHistory WHERE timestamp >= ?`,
      [new Date(startTime).toISOString()]
    );
    for (const r of rows) {
      const t = new Date(r.timestamp).getTime();
      if (t < startTime || t > now) continue;
      const idx = Math.min(Math.floor((t - startTime) / bucketMs), bucketCount - 1);
      const tk = parseJson(r.tokens, {}) || {};
      const cached = tk.cached_tokens || tk.cache_read_input_tokens || 0;
      buckets[idx].tokens += (r.promptTokens || 0) + (r.completionTokens || 0);
      buckets[idx].cachedTokens += cached;
      buckets[idx].cost += r.cost || 0;
      buckets[idx].requests += 1;
      rowSeries(buckets[idx].series, r, names, cached);
    }
    return buckets;
  }

  const labelFn = (d) => d.toLocaleDateString("en-US", { month: "short", day: "numeric" });

  if (period === "all") {
    const dayRows = loadDaysInRange(db, null);
    if (!dayRows.length) return [];
    const dayMap = {};
    for (const r of dayRows) dayMap[r.dateKey] = parseJson(r.data, {});

    const earliest = new Date(dayRows[0].dateKey + "T00:00:00");
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const diffDays = Math.max(1, Math.round((today - earliest) / 86400000) + 1);

    return Array.from({ length: diffDays }, (_, i) => {
      const d = new Date(earliest);
      d.setDate(d.getDate() + i);
      const dateKey = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
      const dayData = dayMap[dateKey];
      return {
        date: dateKey,
        label: labelFn(d),
        tokens: dayData ? (dayData.promptTokens || 0) + (dayData.completionTokens || 0) : 0,
        promptTokens: dayData ? (dayData.promptTokens || 0) : 0,
        completionTokens: dayData ? (dayData.completionTokens || 0) : 0,
        cachedTokens: dayData ? (dayData.cachedTokens || 0) : 0,
        cost: dayData ? (dayData.cost || 0) : 0,
        requests: dayData ? (dayData.requests || 0) : 0,
        series: daySeries(dayData, names),
      };
    });
  }

  const bucketCount = period === "7d" ? 7 : period === "30d" ? 30 : 60;
  const today = new Date();

  // Build map of dateKey → day data
  const dayRows = loadDaysInRange(db, bucketCount);
  const dayMap = {};
  for (const r of dayRows) dayMap[r.dateKey] = parseJson(r.data, {});

  return Array.from({ length: bucketCount }, (_, i) => {
    const d = new Date(today);
    d.setDate(d.getDate() - (bucketCount - 1 - i));
    const dateKey = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
    const dayData = dayMap[dateKey];
    return {
      label: labelFn(d),
      tokens: dayData ? (dayData.promptTokens || 0) + (dayData.completionTokens || 0) : 0,
      promptTokens: dayData ? (dayData.promptTokens || 0) : 0,
      completionTokens: dayData ? (dayData.completionTokens || 0) : 0,
      cachedTokens: dayData ? (dayData.cachedTokens || 0) : 0,
      cacheCreationTokens: dayData ? (dayData.cacheCreationTokens || 0) : 0,
      cost: dayData ? (dayData.cost || 0) : 0,
      requests: dayData ? (dayData.requests || 0) : 0,
      series: daySeries(dayData, names),
    };
  });
}

function formatLogDate(date = new Date()) {
  const pad = (n) => String(n).padStart(2, "0");
  return `${pad(date.getDate())}-${pad(date.getMonth() + 1)}-${date.getFullYear()} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

// Push a (possibly failed/pending) entry into the recent ring so the dashboard's
// Live Queue can show done/failed counts. Successes are recorded via saveRequestUsage.
// Failed/pending entries are also persisted to usageHistory so day-session stats
// (throughput / done / failed) can be computed over the full day, not just the ring.
export async function appendRequestLog(entry = {}) {
  try {
    const e = entry || {};
    const timestamp = e.timestamp || new Date().toISOString();
    const status = e.status || "ok";
    const agent = e.agent || getAgentTag();
    pushToRing({
      timestamp,
      provider: e.provider || "",
      model: e.model || "",
      connectionId: e.connectionId || null,
      apiKey: e.apiKey || null,
      endpoint: e.endpoint || null,
      cost: 0,
      status,
      tokens: e.tokens || {},
      agent,
      traceId: e.traceId || getCurrentTraceId() || null,
    });
    // Persist failed attempts to DB (successes go through saveRequestUsage) so
    // day-session failed counts survive restarts and aren't limited to the ring.
    const isDiag = /cache_diag/i.test(status) || (e.event && typeof e.event === "string");
    const isFailed = /fail|error/i.test(status);
    if (isFailed || isDiag) {
      const db = await getAdapter();
      db.run(
        `INSERT INTO usageHistory(timestamp, provider, model, combo, connectionId, apiKey, endpoint, promptTokens, completionTokens, cost, status, tokens, meta, traceId)
         VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          timestamp,
          e.provider || null,
          e.model || null,
          getCurrentCombo(),
          e.connectionId || null,
          e.apiKey || null,
          e.endpoint || null,
          0, 0, 0,
          status,
          "{}",
          stringifyJson({ ...(agent ? { agent } : {}), ...(isDiag ? { event: e.event || status, provider: e.provider || null, model: e.model || null, clientMarkerCount: e.clientMarkerCount, limit: e.limit, sessionId: e.sessionId || null, from: e.from || null, to: e.to || null, reason: e.reason || null } : {}) }),
          e.traceId || getCurrentTraceId() || null,
        ]
      );
    }
    scheduleStatsEvent("update", 250);
  } catch {}
}

export async function getRecentLogs(limit = 200) {
  try {
    const db = await getAdapter();
    const rows = db.all(
      `SELECT timestamp, provider, model, connectionId, promptTokens, completionTokens, status, tokens FROM usageHistory ORDER BY id DESC LIMIT ?`,
      [limit],
    );
    if (!rows.length) return [];

    const connMap = {};
    try {
      const { getProviderConnections } = await import("./connectionsRepo.js");
      const connections = await getProviderConnections();
      for (const c of connections) connMap[c.id] = c.name || c.email || "";
    } catch {}

    return rows.map((r) => {
      const ts = formatLogDate(new Date(r.timestamp));
      const p = r.provider?.toUpperCase() || "-";
      const m = r.model || "-";
      const account = connMap[r.connectionId] || (r.connectionId ? r.connectionId.slice(0, 8) : "-");
      const tk = r.tokens ? parseJson(r.tokens, {}) : {};
      const sent = r.promptTokens ?? tk.prompt_tokens ?? "-";
      const received = r.completionTokens ?? tk.completion_tokens ?? "-";
      return `${ts} | ${m} | ${p} | ${account} | ${sent} | ${received} | ${r.status || "-"}`;
    });
  } catch (e) {
    console.error("[usageRepo] getRecentLogs failed:", e.message);
    return [];
  }
}
