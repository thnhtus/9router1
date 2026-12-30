// Jev (System One) routing persistence: per-decision log (capped), hourly counters (kept),
// and circuit-breaker events. Optional offload to Postgres/Supabase; SQLite stays fallback.
import crypto from "node:crypto";
import { getAdapter } from "@/lib/db/driver.js";
import { isPostgresEnabled, pgQuery } from "@/lib/db/postgres.js";
import { supabaseEnabled } from "@/lib/db/supabaseRest.js";
import { parseJson } from "@/lib/db/helpers/jsonCol.js";
import { getMeta, setMeta } from "@/lib/db/helpers/metaStore.js";
import { getConsistentMachineId } from "@/shared/utils/machineId.js";
import { isBackendBackedOff, isHeavyOffloadEnabled, isOffloadEnabled, markBackendError, markBackendSuccess, resolveBackend } from "@/lib/db/storage/resolver.js";
import { enqueueObservability } from "@/lib/db/storage/observabilityQueue.js";
import { enqueueOutbox, registerOutboxHandler } from "@/lib/db/storage/outbox.js";
import { supaDelete, supaGet, supaGetAll, supaGetWithCount, supaPatch, supaUpsert } from "@/lib/db/storage/remote.js";
import { retentionCutoffIso } from "@/lib/db/storage/mapping.js";

const MAX_ROWS = 1000;
const PRUNE_EVERY = 50;
let inserts = 0;
const hourOf = (ms = Date.now()) => new Date(Math.floor(ms / 3600000) * 3600000).toISOString();
let instancePromise = null;
function getInstanceId() {
  if (!instancePromise) instancePromise = Promise.resolve(getConsistentMachineId()).catch(() => "local");
  return instancePromise;
}

function remoteEnvConfigured() {
  if (process.env.NODE_ENV === "test" && process.env.STORAGE_OFFLOAD_ENABLED !== "true") return false;
  return isOffloadEnabled() && (isPostgresEnabled() || supabaseEnabled());
}
function entityRemote(entity) {
  return remoteEnvConfigured() && resolveBackend(entity) !== "sqlite";
}

async function pgBumpHour(comboName, { total = 0, failed = 0, skipped = 0, latencyMs = null }) {
  const n = latencyMs == null ? 0 : 1;
  const res = await pgQuery(
    `INSERT INTO "jevHourly"(hour, comboName, total, failed, skipped, latencySum, latencyN) VALUES($1, $2, $3, $4, $5, $6, $7)
     ON CONFLICT(hour, comboName) DO UPDATE SET total = "jevHourly".total + EXCLUDED.total, failed = "jevHourly".failed + EXCLUDED.failed,
       skipped = "jevHourly".skipped + EXCLUDED.skipped, latencySum = "jevHourly".latencySum + EXCLUDED.latencySum, latencyN = "jevHourly".latencyN + EXCLUDED.latencyN`,
    [hourOf(), comboName || "", total, failed, skipped, n ? Math.round(latencyMs) : 0, n],
  );
  if (!res) throw new Error("postgres jevHourly write failed");
  markBackendSuccess("jevHourly", "postgres");
}

async function supaBumpHour(payload) {
  const instanceId = await getInstanceId();
  await import("@/lib/db/storage/remote.js").then((m) => m.supaRpc("jevHourly", "jev_hourly_inc", {
    p_instance_id: instanceId, p_hour: payload.hour, p_combo_name: payload.comboName || "",
    p_total: payload.total || 0, p_failed: payload.failed || 0, p_skipped: payload.skipped || 0,
    p_latency_sum: payload.latencySum || 0, p_latency_n: payload.latencyN || 0,
  }));
}

async function sendJevHourlyInc(payload) {
  if (isPostgresEnabled() && !isBackendBackedOff("jevHourly", "postgres")) {
    try { await pgBumpHour(payload.comboName, payload); return; }
    catch (e) { markBackendError("jevHourly", "postgres", e); if (!supabaseEnabled()) throw e; }
  }
  if (supabaseEnabled()) {
    await supaBumpHour(payload);
    return;
  }
  throw new Error("no remote backend configured");
}

registerOutboxHandler("jevHourly", async (payload) => { await sendJevHourlyInc(payload); });

function bumpHourSqlite(a, comboName, payload) {
  const hasLatencyMs = payload.latencyMs != null;
  const latencyN = payload.latencyN != null ? payload.latencyN : (hasLatencyMs ? 1 : 0);
  const latencySum = payload.latencySum != null ? payload.latencySum : (hasLatencyMs ? Math.round(payload.latencyMs) : 0);
  a.run(
    `INSERT INTO jevHourly(hour, comboName, total, failed, skipped, latencySum, latencyN) VALUES(?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(hour, comboName) DO UPDATE SET total = total + excluded.total, failed = failed + excluded.failed,
       skipped = skipped + excluded.skipped, latencySum = latencySum + excluded.latencySum, latencyN = latencyN + excluded.latencyN`,
    [payload.hour || hourOf(), comboName || "", payload.total || 0, payload.failed || 0, payload.skipped || 0, latencySum, latencyN],
  );
}

async function accumulateHour(comboName, { total = 0, failed = 0, skipped = 0, latencyMs = null }) {
  const n = latencyMs == null ? 0 : 1;
  const payload = { hour: hourOf(), comboName: comboName || "", total, failed, skipped, latencySum: n ? Math.round(latencyMs) : 0, latencyN: n };
  if (remoteEnvConfigured()) {
    const fallback = async (err) => {
      if (err) markBackendError("jevHourly", isPostgresEnabled() ? "postgres" : "supabase", err);
      const a = await getAdapter();
      bumpHourSqlite(a, comboName, payload);
      await enqueueOutbox({ entity: "jevHourly", op: "inc", rowKey: `${payload.hour}|${payload.comboName}|${Date.now()}-${crypto.randomBytes(4).toString("hex")}`, payload }).catch(() => {});
    };
    if (!entityRemote("jevHourly")) { await fallback(null); return; }
    try { await sendJevHourlyInc(payload); }
    catch (e) { await fallback(e); }
    return;
  }
  const a = await getAdapter();
  bumpHourSqlite(a, comboName, payload);
}

async function sendRawJevLog(entry, requestObj, responseObj) {
  if (isPostgresEnabled()) {
    const res = await pgQuery(
      `INSERT INTO "jevLogs"(createdAt, comboName, routerModel, choice, confidence, latencyMs, status, error, request, response)
       VALUES($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
      [entry.createdAt, entry.comboName ?? null, entry.routerModel ?? null, entry.choice ?? null, entry.confidence ?? null, entry.latencyMs ?? null, entry.status ?? null, entry.error ?? null, requestObj ? JSON.stringify(requestObj) : null, responseObj ? JSON.stringify(responseObj) : null],
    );
    if (!res) throw new Error("postgres jevLogs insert failed");
    markBackendSuccess("jevLogs", "postgres");
    return;
  }
  if (supabaseEnabled()) {
    const row = {
      createdAt: entry.createdAt, comboName: entry.comboName ?? null, routerModel: entry.routerModel ?? null,
      choice: entry.choice ?? null, confidence: entry.confidence ?? null, latencyMs: entry.latencyMs ?? null,
      status: entry.status ?? null, error: entry.error ?? null, request: requestObj ?? null, response: responseObj ?? null,
    };
    await supaUpsert("jevLogs", [row], { resolution: "merge-duplicates" });
    return;
  }
  throw new Error("no remote backend configured");
}

export async function appendJevLog(e) {
  const nowIso = new Date().toISOString();
  const requestStr = e.request ? JSON.stringify(e.request) : null;
  const responseStr = e.response ? JSON.stringify(e.response) : null;
  const failed = e.error ? 1 : 0;
  const entry = { createdAt: nowIso, comboName: e.comboName ?? null, routerModel: e.routerModel ?? null, choice: e.choice ?? null, confidence: e.confidence ?? null, latencyMs: e.latencyMs ?? null, status: e.status ?? null, error: e.error ?? null };
  if (remoteEnvConfigured() && isHeavyOffloadEnabled("jevLogs")) {
    if (entityRemote("jevLogs")) {
      try { await sendRawJevLog(entry, e.request ?? null, e.response ?? null); }
      catch (err) {
        markBackendError("jevLogs", isPostgresEnabled() ? "postgres" : "supabase", err);
        enqueueObservability("jevLogs", { entry, request: e.request ?? null, response: e.response ?? null }, async (payload) => {
          if (resolveBackend("jevLogs") === "sqlite") throw new Error("remote backend unavailable");
          await sendRawJevLog(payload.entry, payload.request, payload.response);
        });
      }
    } else {
      enqueueObservability("jevLogs", { entry, request: e.request ?? null, response: e.response ?? null }, async (payload) => {
        if (resolveBackend("jevLogs") === "sqlite") throw new Error("remote backend unavailable");
        await sendRawJevLog(payload.entry, payload.request, payload.response);
      });
    }
    await accumulateHour(e.comboName, { total: 1, failed, latencyMs: e.error ? null : e.latencyMs });
    scheduleJevPush();
    return;
  }
  const a = await getAdapter();
  a.transaction(() => {
    a.run(
      `INSERT INTO jevLogs(createdAt, comboName, routerModel, choice, confidence, latencyMs, status, error, request, response)
       VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [nowIso, entry.comboName, entry.routerModel, entry.choice, entry.confidence, entry.latencyMs, entry.status, entry.error, requestStr, responseStr],
    );
    bumpHourSqlite(a, e.comboName, { hour: hourOf(), total: 1, failed, latencyMs: e.error ? null : e.latencyMs });
  });
  if (++inserts % PRUNE_EVERY === 0) a.run(`DELETE FROM jevLogs WHERE id <= (SELECT MAX(id) FROM jevLogs) - ?`, [MAX_ROWS]);
  scheduleJevPush();
}

/** A request skipped Jev because the breaker was open. */
export async function countJevSkip(comboName) {
  await accumulateHour(comboName, { skipped: 1 });
}

function breakerRowLocal({ kind, failStreak, reason, until }) {
  return { at: new Date().toISOString(), kind, failStreak, reason, until: until ? new Date(until).toISOString() : null };
}
async function sendBreakerInsert(row) {
  const payload = { ...row, instanceId: await getInstanceId(), localId: row.localId || String(Date.now() * 1000 + Math.floor(Math.random() * 1000)) };
  if (isPostgresEnabled() && !isBackendBackedOff("jevBreakerEvents", "postgres")) {
    try {
      const res = await pgQuery(
        `INSERT INTO "jevBreakerEvents"(at, kind, failStreak, reason, until) VALUES($1, $2, $3, $4, $5)`,
        [payload.at, payload.kind, payload.failStreak, payload.reason, payload.until],
      );
      if (!res) throw new Error("postgres jevBreakerEvents insert failed");
      markBackendSuccess("jevBreakerEvents", "postgres");
      return payload;
    } catch (e) {
      markBackendError("jevBreakerEvents", "postgres", e);
      if (!supabaseEnabled()) throw e;
    }
  }
  if (supabaseEnabled()) {
    await supaUpsert("jevBreakerEvents", [payload], { onConflict: "instance_id,local_id", resolution: "ignore-duplicates" });
    return payload;
  }
  throw new Error("no remote backend configured");
}
registerOutboxHandler("jevBreakerEvents", async (payload) => { await sendBreakerInsert(payload); });

export async function recordBreakerEvent({ kind, failStreak = 0, reason = null, until = null }) {
  const local = breakerRowLocal({ kind, failStreak, reason, until });
  if (remoteEnvConfigured()) {
    const fallback = async (err) => {
      if (err) markBackendError("jevBreakerEvents", isPostgresEnabled() ? "postgres" : "supabase", err);
      const a = await getAdapter();
      a.run(`INSERT INTO jevBreakerEvents(at, kind, failStreak, reason, until) VALUES(?, ?, ?, ?, ?)`, [local.at, local.kind, local.failStreak, local.reason, local.until]);
      const payload = { ...local, instanceId: await getInstanceId(), localId: local.localId || String(Date.now() * 1000 + Math.floor(Math.random() * 1000)) };
      await enqueueOutbox({ entity: "jevBreakerEvents", op: "upsert", rowKey: payload.localId, payload }).catch(() => {});
    };
    if (!entityRemote("jevBreakerEvents")) { await fallback(null); return; }
    try { await sendBreakerInsert(local); } catch (e) { await fallback(e); }
    scheduleJevPush();
    return;
  }
  const a = await getAdapter();
  a.run(`INSERT INTO jevBreakerEvents(at, kind, failStreak, reason, until) VALUES(?, ?, ?, ?, ?)`,
    [local.at, kind, failStreak, reason, local.until]);
  scheduleJevPush();
}

/** Epoch ms the breaker stays open until, if the latest event is a still-valid 'open' (survives restarts). */
export async function loadOpenBreaker() {
  if (isPostgresEnabled()) {
    try {
      const res = await pgQuery(`SELECT kind, until FROM "jevBreakerEvents" WHERE kind IN ('open', 'close') ORDER BY id DESC LIMIT 1`);
      if (res?.rows?.length != null) {
        const row = res.rows[0];
        const until = row?.kind === "open" && row.until ? Date.parse(row.until) : 0;
        return until > Date.now() ? until : 0;
      }
    } catch { /* fall through */ }
  }
  try {
    if (entityRemote("jevBreakerEvents") && supabaseEnabled()) {
      const rows = await supaGet("jevBreakerEvents", `select=kind,until&kind=in.(open,close)&order=at.desc,local_id.desc&limit=1`);
      if (Array.isArray(rows)) {
        const row = rows[0];
        const until = row?.kind === "open" && row.until ? Date.parse(row.until) : 0;
        return until > Date.now() ? until : 0;
      }
    }
  } catch { /* fall through */ }
  const a = await getAdapter();
  const row = a.get(`SELECT kind, until FROM jevBreakerEvents WHERE kind IN ('open', 'close') ORDER BY id DESC LIMIT 1`);
  const until = row?.kind === "open" && row.until ? Date.parse(row.until) : 0;
  return until > Date.now() ? until : 0;
}

/** Newest first. List rows omit bodies; pass id to get one row with request/response. */
export async function listJevLogs({ limit = 100, before, page } = {}) {
  const lim = Math.min(Math.max(Number(limit) || 100, 1), 500);
  const withSkill = (rows) =>
    rows.map((r) => {
      const body = parseJson(r.response, null);
      const choice = body?.answers?.skill?.choice;
      const out = { ...r, skill: typeof choice === "string" && choice !== "none" ? choice : null };
      delete out.response;
      return out;
    });

  if (isPostgresEnabled()) {
    try {
      if (page) {
        const p = Math.max(Number(page) || 1, 1);
        const offset = (p - 1) * lim;
        const res = await pgQuery(
          `SELECT id, createdAt, comboName, routerModel, choice, confidence, latencyMs, status, error, response FROM "jevLogs"
           ORDER BY id DESC LIMIT $1 OFFSET $2`,
          [lim, offset],
        );
        if (res?.rows?.length != null) return withSkill(res.rows.map((r) => ({ ...r, response: typeof r.response === "string" ? r.response : JSON.stringify(r.response ?? null) })));
      } else {
        const res = before
          ? await pgQuery(
              `SELECT id, createdAt, comboName, routerModel, choice, confidence, latencyMs, status, error, response FROM "jevLogs"
               WHERE id < $1 ORDER BY id DESC LIMIT $2`,
              [before, lim],
            )
          : await pgQuery(
              `SELECT id, createdAt, comboName, routerModel, choice, confidence, latencyMs, status, error, response FROM "jevLogs"
               ORDER BY id DESC LIMIT $1`,
              [lim],
            );
        if (res?.rows?.length != null) return withSkill(res.rows.map((r) => ({ ...r, response: typeof r.response === "string" ? r.response : JSON.stringify(r.response ?? null) })));
      }
    } catch {
      // fall through
    }
  }
  try {
    if (entityRemote("jevLogs") && supabaseEnabled()) {
      const qs = ["select=*", "order=id.desc", `limit=${lim}`];
      if (page) qs.push(`offset=${(Math.max(Number(page) || 1, 1) - 1) * lim}`);
      else if (before != null) qs.push(`id=lt.${encodeURIComponent(before)}`);
      const rows = await supaGet("jevLogs", qs.join("&"));
      if (Array.isArray(rows)) return withSkill(rows);
    }
  } catch { /* fall through to SQLite */ }
  const a = await getAdapter();
  if (page) {
    const p = Math.max(Number(page) || 1, 1);
    const offset = (p - 1) * lim;
    return withSkill(await a.all(
      `SELECT id, createdAt, comboName, routerModel, choice, confidence, latencyMs, status, error, response FROM jevLogs
       ORDER BY id DESC LIMIT ? OFFSET ?`,
      [lim, offset],
    ));
  }
  return withSkill(await a.all(
    `SELECT id, createdAt, comboName, routerModel, choice, confidence, latencyMs, status, error, response FROM jevLogs
     ${before ? "WHERE id < ?" : ""} ORDER BY id DESC LIMIT ?`,
    before ? [before, lim] : [lim],
  ));
}

export async function countJevLogs() {
  if (entityRemote("jevLogs") && supabaseEnabled()) {
    try { const { total } = await supaGetWithCount("jevLogs", "select=id&limit=1"); return total; } catch { /* fall through */ }
  }
  if (isPostgresEnabled()) {
    try {
      const res = await pgQuery(`SELECT COUNT(*) AS n FROM "jevLogs"`);
      if (res?.rows?.length) return Number(res.rows[0].n) || 0;
    } catch {
      // fall through
    }
  }
  const a = await getAdapter();
  const row = a.get(`SELECT COUNT(*) AS n FROM jevLogs`);
  return row?.n ?? 0;
}

export async function getJevLog(id) {
  if (isPostgresEnabled()) {
    try {
      const res = await pgQuery(`SELECT * FROM "jevLogs" WHERE id = $1`, [id]);
      if (res?.rows?.length) {
        const row = res.rows[0];
        return { ...row, request: parseJson(row.request, null), response: parseJson(row.response, null) };
      }
      return null;
    } catch {
      // fall through
    }
  }
  if (entityRemote("jevLogs") && supabaseEnabled()) {
    try {
      const rows = await supaGet("jevLogs", `select=*&id=eq.${encodeURIComponent(id)}&limit=1`);
      const row = rows?.[0];
      if (row) return { ...row, request: parseJson(row.request, null), response: parseJson(row.response, null) };
      return null;
    } catch { /* fall through */ }
  }
  const a = await getAdapter();
  const row = a.get(`SELECT * FROM jevLogs WHERE id = ?`, [id]);
  return row ? { ...row, request: parseJson(row.request, null), response: parseJson(row.response, null) } : null;
}

/** Members Jev auto-removed from combos (newest first). reason = "combo: model". */
export async function listJevDrops(limit = 20) {
  if (entityRemote("jevBreakerEvents") && supabaseEnabled()) {
    try {
      const lim = Math.min(Math.max(Number(limit) || 20, 1), 500);
      const rows = await supaGet("jevBreakerEvents", `select=at,fail_streak,reason&kind=eq.drop&order=at.desc&limit=${lim}`);
      if (Array.isArray(rows)) return rows.map((r) => ({ at: r.at, failStreak: r.failStreak ?? r.fail_streak, reason: r.reason }));
    } catch { /* fall through */ }
  }
  if (isPostgresEnabled()) {
    try {
      const res = await pgQuery(`SELECT at, failStreak, reason FROM "jevBreakerEvents" WHERE kind = 'drop' ORDER BY at DESC, id DESC LIMIT $1`, [limit]);
      if (res?.rows?.length != null) return res.rows;
    } catch {
      // fall through
    }
  }
  const a = await getAdapter();
  return a.all(`SELECT at, failStreak, reason FROM jevBreakerEvents WHERE kind = 'drop' ORDER BY at DESC, id DESC LIMIT ?`, [limit]);
}

/** Combo health transitions (drop, bench, restore) within the last `days` days (newest first). */
export async function listComboHealthEvents({ days = 30, limit = 100 } = {}) {
  const cutoff = new Date(Date.now() - Math.max(1, Number(days) || 30) * 86400000).toISOString();
  const lim = Math.min(Math.max(Number(limit) || 100, 1), 500);
  if (isPostgresEnabled()) {
    try {
      const res = await pgQuery(
        `SELECT at, kind, failStreak, reason, until FROM "jevBreakerEvents" WHERE kind IN ('drop', 'bench', 'restore') AND at >= $1 ORDER BY at DESC, id DESC LIMIT $2`,
        [cutoff, lim],
      );
      if (res?.rows?.length != null) return res.rows;
    } catch {
      // fall through
    }
  }
  if (entityRemote("jevBreakerEvents") && supabaseEnabled()) {
    try {
      const rows = await supaGet("jevBreakerEvents", `select=at,kind,fail_streak,reason,until&kind=in.(drop,bench,restore)&at=gte.${encodeURIComponent(cutoff)}&order=at.desc&limit=${lim}`);
      if (Array.isArray(rows)) return rows.map((r) => ({ at: r.at, kind: r.kind, failStreak: r.failStreak ?? r.fail_streak, reason: r.reason, until: r.until ?? null }));
    } catch { /* fall through */ }
  }
  const a = await getAdapter();
  return a.all(
    `SELECT at, kind, failStreak, reason, until FROM jevBreakerEvents WHERE kind IN ('drop', 'bench', 'restore') AND at >= ? ORDER BY at DESC, id DESC LIMIT ?`,
    [cutoff, lim],
  );
}

/** Clears the per-request log only; hourly counters and breaker history are kept. */
export async function clearJevLogs() {
  if (entityRemote("jevLogs") && supabaseEnabled()) {
    try { await supaDelete("jevLogs", "id=gt.0"); return; } catch { /* fall through */ }
  }
  if (isPostgresEnabled()) {
    try {
      await pgQuery(`DELETE FROM "jevLogs"`);
      return;
    } catch {
      // fall through
    }
  }
  const a = await getAdapter();
  a.run(`DELETE FROM jevLogs`);
}

/** combo → chosen model counts over the kept window; null choice = Jev gave no decision (fallback order). */
export async function jevFlows() {
  if (entityRemote("jevLogs") && supabaseEnabled()) {
    try {
      const rows = await supaGetAll("jevLogs", "select=combo_name,choice&limit=1000");
      const map = new Map();
      for (const r of rows) {
        const combo = r.comboName ?? r.combo_name ?? null;
        const choice = r.choice ?? null;
        const key = `${combo}\n${choice}`;
        map.set(key, (map.get(key) || 0) + 1);
      }
      return [...map.entries()].map(([key, n]) => { const [combo, choice] = key.split("\n"); return { combo, choice: choice === "null" ? null : choice, n }; });
    } catch { /* fall through */ }
  }
  if (isPostgresEnabled()) {
    try {
      const res = await pgQuery(`SELECT comboName AS combo, choice, COUNT(*) AS n FROM "jevLogs" GROUP BY comboName, choice`);
      if (res?.rows?.length != null) return res.rows;
    } catch {
      // fall through
    }
  }
  const a = await getAdapter();
  return a.all(`SELECT comboName AS combo, choice, COUNT(*) AS n FROM jevLogs GROUP BY comboName, choice`);
}

/** Totals over the last `hours` (whole hour buckets, current included) plus the per-hour series. */
export async function jevStats(hours = 1) {
  const since = hourOf(Date.now() - (hours - 1) * 3600000);
  if (entityRemote("jevHourly") && supabaseEnabled()) {
    try {
      const rows = await supaGetAll("jevHourly", `select=hour,total,failed,skipped,latency_sum,latency_n&hour=gte.${encodeURIComponent(since)}&limit=1000`);
      const map = new Map();
      for (const r of rows) {
        const hour = r.hour;
        const cur = map.get(hour) || { hour, total: 0, failed: 0, skipped: 0, latencySum: 0, latencyN: 0 };
        cur.total += Number(r.total || 0); cur.failed += Number(r.failed || 0); cur.skipped += Number(r.skipped || 0);
        cur.latencySum += Number(r.latencySum ?? r.latency_sum ?? 0); cur.latencyN += Number(r.latencyN ?? r.latency_n ?? 0);
        map.set(hour, cur);
      }
      if (map.size || rows.length === 0) {
        const series = [...map.values()].sort((a, b) => String(a.hour).localeCompare(String(b.hour)));
        const sum = (k) => series.reduce((s, r) => s + (r[k] || 0), 0);
        const latencyN = sum("latencyN");
        return { total: sum("total"), failed: sum("failed"), skipped: sum("skipped"), avgLatencyMs: latencyN ? Math.round(sum("latencySum") / latencyN) : null, series: series.map((r) => ({ hour: r.hour, total: r.total, failed: r.failed, skipped: r.skipped })) };
      }
    } catch { /* fall through */ }
  }
  if (isPostgresEnabled()) {
    try {
      const res = await pgQuery(
        `SELECT hour, SUM(total) AS total, SUM(failed) AS failed, SUM(skipped) AS skipped,
                SUM(latencySum) AS latencySum, SUM(latencyN) AS latencyN
         FROM "jevHourly" WHERE hour >= $1 GROUP BY hour ORDER BY hour`,
        [since],
      );
      if (res?.rows?.length != null) {
        const series = res.rows;
        const sum = (k) => series.reduce((s, r) => s + (r[k] || 0), 0);
        const latencyN = sum("latencyN");
        return {
          total: sum("total"), failed: sum("failed"), skipped: sum("skipped"),
          avgLatencyMs: latencyN ? Math.round(sum("latencySum") / latencyN) : null,
          series: series.map((r) => ({ hour: r.hour, total: r.total, failed: r.failed, skipped: r.skipped })),
        };
      }
    } catch {
      // fall through
    }
  }
  const a = await getAdapter();
  const series = a.all(
    `SELECT hour, SUM(total) AS total, SUM(failed) AS failed, SUM(skipped) AS skipped,
            SUM(latencySum) AS latencySum, SUM(latencyN) AS latencyN
     FROM jevHourly WHERE hour >= ? GROUP BY hour ORDER BY hour`,
    [since],
  );
  const sum = (k) => series.reduce((s, r) => s + (r[k] || 0), 0);
  const latencyN = sum("latencyN");
  return {
    total: sum("total"), failed: sum("failed"), skipped: sum("skipped"),
    avgLatencyMs: latencyN ? Math.round(sum("latencySum") / latencyN) : null,
    series: series.map((r) => ({ hour: r.hour, total: r.total, failed: r.failed, skipped: r.skipped })),
  };
}

// ─── Optional Supabase push (aggregates only) ───────────────────────────
// Enabled when JEV_SUPABASE_URL + JEV_SUPABASE_SECRET_KEY are set (server-side secret key;
// tables have RLS on with no policies, so anon/publishable keys can't read or write).
const PUSH_DELAY_MS = 60 * 1000;
let pushTimer = null;

function scheduleJevPush() {
  if (isOffloadEnabled()) return;
  if (pushTimer || !process.env.JEV_SUPABASE_URL || !process.env.JEV_SUPABASE_SECRET_KEY) return;
  pushTimer = setTimeout(() => {
    pushTimer = null;
    pushJevMetrics().catch((e) => console.warn(`[JEV] supabase push failed: ${e.message}`));
  }, PUSH_DELAY_MS);
  pushTimer.unref?.();
}

async function postRows(table, onConflict, rows, prefer) {
  if (!rows.length) return;
  const url = `${process.env.JEV_SUPABASE_URL.replace(/\/$/, "")}/rest/v1/${table}?on_conflict=${onConflict}`;
  const key = process.env.JEV_SUPABASE_SECRET_KEY;
  const res = await fetch(url, {
    method: "POST",
    headers: { apikey: key, Authorization: `Bearer ${key}`, "Content-Type": "application/json", Prefer: `resolution=${prefer},return=minimal` },
    body: JSON.stringify(rows),
    signal: AbortSignal.timeout(15000),
  });
  if (!res.ok) throw new Error(`${table}: HTTP ${res.status} ${(await res.text()).slice(0, 200)}`);
}

/**
 * Push hourly counters touched since the last push (re-sending whole buckets, so it is an
 * idempotent overwrite) and breaker events not yet sent. Cursors live in _meta.
 */
export async function pushJevMetrics() {
  const a = await getAdapter();
  const instanceId = await getConsistentMachineId(); // salted hash, not the raw machine id
  const fromHour = (await getMeta("jevPushedHour")) || "";
  const lastEventId = Number(await getMeta("jevPushedEventId")) || 0;
  const nowHour = hourOf();

  const hourly = a.all(`SELECT * FROM jevHourly WHERE hour >= ? ORDER BY hour`, [fromHour]);
  await postRows("jev_hourly", "instance_id,hour,combo_name", hourly.map((r) => ({
    instance_id: instanceId, hour: r.hour, combo_name: r.comboName, total: r.total, failed: r.failed,
    skipped: r.skipped, latency_sum: r.latencySum, latency_n: r.latencyN, updated_at: new Date().toISOString(),
  })), "merge-duplicates");
  // Current hour keeps changing → next push re-sends from it.
  await setMeta("jevPushedHour", nowHour);

  const events = a.all(`SELECT * FROM jevBreakerEvents WHERE id > ? ORDER BY id LIMIT 500`, [lastEventId]);
  await postRows("jev_breaker_events", "instance_id,local_id", events.map((e) => ({
    instance_id: instanceId, local_id: e.id, at: e.at, kind: e.kind, fail_streak: e.failStreak, reason: e.reason,
  })), "ignore-duplicates");
  if (events.length) await setMeta("jevPushedEventId", events.at(-1).id);
  return { hourly: hourly.length, events: events.length };
}


/** Retention 30d (configurable) for raw jevLogs. */
export async function pruneJevLogs({ days = Number(process.env.JEV_LOGS_RETENTION_DAYS || 30) } = {}) {
  const cutoff = retentionCutoffIso(days);
  if (entityRemote("jevLogs") && supabaseEnabled()) {
    try {
      const rows = await supaGet("jevLogs", `select=id&created_at=lt.${encodeURIComponent(cutoff)}&limit=1000`);
      for (const r of rows || []) await supaDelete("jevLogs", `id=eq.${encodeURIComponent(r.id)}`);
      return (rows || []).length;
    } catch { /* fall through */ }
  }
  if (isPostgresEnabled()) {
    const res = await pgQuery(`DELETE FROM "jevLogs" WHERE "createdAt" < $1`, [cutoff]);
    if (res) return res.rowCount || 0;
  }
  const a = await getAdapter();
  const res = a.run(`DELETE FROM jevLogs WHERE createdAt < ?`, [cutoff]);
  return res?.changes || 0;
}
