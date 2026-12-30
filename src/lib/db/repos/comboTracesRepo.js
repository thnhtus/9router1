import { v4 as uuidv4 } from "uuid";
import { getAdapter } from "../driver.js";
import { parseJson, stringifyJson } from "../helpers/jsonCol.js";
import { isPostgresEnabled, pgQuery } from "../postgres.js";
import { supabaseEnabled } from "../supabaseRest.js";
import { isOffloadEnabled, markBackendError, markBackendSuccess, resolveBackend } from "../storage/resolver.js";
import { enqueueObservability } from "../storage/observabilityQueue.js";
import { supaDelete, supaGet, supaUpsert } from "../storage/remote.js";

const MAX_ROWS = 100;
const MAX_TIME = 8.64e15;

export function normalizeStartedAt(v) {
  if (typeof v === "number" && Number.isFinite(v)) return Math.trunc(v);
  const s = String(v ?? "").trim();
  if (!s) return Date.now();
  if (/^-?\d+(\.\d+)?$/.test(s)) {
    const n = Number(s);
    return Number.isFinite(n) && Math.abs(n) < MAX_TIME ? Math.trunc(n) : Date.now();
  }
  const t = Date.parse(s);
  return Number.isNaN(t) ? Date.now() : t;
}

export function rowToTrace(row) {
  if (!row) return null;
  return {
    id: row.id == null ? null : String(row.id),
    combo: row.combo,
    strategy: row.strategy,
    status: row.status,
    cost: Number(row.cost) || 0,
    attempts: typeof row.attempts === "string" ? parseJson(row.attempts, []) : (row.attempts || []),
    startedAt: normalizeStartedAt(row.startedAt ?? row.started_at),
    endedAt: row.endedAt == null && row.ended_at == null ? null : normalizeStartedAt(row.endedAt ?? row.ended_at),
    level: row.level == null ? null : String(row.level),
    levelSource: row.levelSource ?? row.level_source ?? null,
  };
}

function normalizeTrace(trace) {
  return {
    id: trace.id != null && String(trace.id).trim() ? String(trace.id) : uuidv4(),
    combo: String(trace.combo ?? ""),
    strategy: String(trace.strategy ?? ""),
    status: String(trace.status ?? ""),
    cost: Number(trace.cost) || 0,
    attempts: Array.isArray(trace.attempts) ? trace.attempts : [],
    startedAt: normalizeStartedAt(trace.startedAt ?? Date.now()),
    endedAt: trace.endedAt == null ? null : normalizeStartedAt(trace.endedAt),
    level: trace.level ?? null,
    levelSource: trace.levelSource ?? null,
  };
}

function remoteEnvConfigured() {
  return isOffloadEnabled() && (isPostgresEnabled() || supabaseEnabled());
}
function remoteConfigured() {
  return remoteEnvConfigured() && resolveBackend("comboTraces") !== "sqlite";
}

async function prunePg() {
  const res = await pgQuery(
    `DELETE FROM "comboTraces" WHERE id NOT IN (SELECT id FROM "comboTraces" ORDER BY "startedAt" DESC, id DESC LIMIT ${MAX_ROWS})`,
  );
  if (!res) throw new Error("postgres comboTraces prune failed");
}

async function pruneSupa() {
  const rows = await supaGet("comboTraces", `select=id,started_at&order=started_at.desc&limit=${MAX_ROWS + 50}`);
  if (!Array.isArray(rows) || rows.length <= MAX_ROWS) return;
  const old = rows.slice(MAX_ROWS).map((r) => r.id).filter(Boolean);
  for (let i = 0; i < old.length; i += 100) {
    const batch = old.slice(i, i + 100).map((id) => encodeURIComponent(id)).join(",");
    await supaDelete("comboTraces", `id=in.(${batch})`);
  }
}

async function insertPg(t) {
  const res = await pgQuery(
    `INSERT INTO "comboTraces"(combo, strategy, status, cost, attempts, "startedAt", "endedAt", level, "levelSource")
     VALUES($1,$2,$3,$4,$5::jsonb,$6,$7,$8,$9) RETURNING *`,
    [t.combo, t.strategy, t.status, t.cost, stringifyJson(t.attempts), t.startedAt, t.endedAt, t.level, t.levelSource],
  );
  if (!res?.rows?.[0]) throw new Error("postgres comboTraces insert failed");
  await prunePg();
  markBackendSuccess("comboTraces", "postgres");
  return rowToTrace(res.rows[0]);
}

async function insertSupa(t) {
  const row = {
    id: t.id, combo: t.combo, strategy: t.strategy, status: t.status, cost: t.cost,
    attempts: t.attempts, startedAt: t.startedAt, endedAt: t.endedAt,
    level: t.level, levelSource: t.levelSource,
  };
  await supaUpsert("comboTraces", [row], { onConflict: "id", resolution: "merge-duplicates" });
  await pruneSupa();
  markBackendSuccess("comboTraces", "supabase");
  return t;
}

async function sendRemote(t) {
  if (resolveBackend("comboTraces") === "sqlite") throw new Error("remote backend in configuration backoff");
  if (isPostgresEnabled()) {
    try { return await insertPg(t); }
    catch (e) {
      markBackendError("comboTraces", "postgres", e);
      if (!supabaseEnabled()) throw e;
    }
  }
  if (supabaseEnabled()) return insertSupa(t);
  throw new Error("no remote backend configured");
}

function pruneSqlite(db) {
  db.run(
    `DELETE FROM comboTraces WHERE rowid NOT IN (SELECT rowid FROM comboTraces ORDER BY CAST(startedAt AS INTEGER) DESC, id DESC LIMIT ?)`,
    [MAX_ROWS],
  );
}

export async function appendComboTrace(trace) {
  const t = normalizeTrace(trace);
  if (remoteEnvConfigured()) {
    try {
      await sendRemote(t);
    } catch (e) {
      console.warn("[comboTracesRepo] remote write failed, queued:", e?.message || e);
      enqueueObservability("comboTraces", t, async (payload) => { await sendRemote(payload); });
    }
    return t;
  }
  const db = await getAdapter();
  const cols = db.all("PRAGMA table_info(comboTraces)") || [];
  const idType = String(cols.find((c) => c.name === "id")?.type || "").toUpperCase();
  db.transaction(() => {
    if (idType === "INTEGER") {
      db.run(
        `INSERT INTO comboTraces(combo, strategy, status, cost, attempts, startedAt, endedAt, level, levelSource) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [t.combo, t.strategy, t.status, t.cost, stringifyJson(t.attempts), t.startedAt, t.endedAt, t.level, t.levelSource],
      );
    } else {
      db.run(
        `INSERT INTO comboTraces(id, combo, strategy, status, cost, attempts, startedAt, endedAt, level, levelSource) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET combo=excluded.combo, strategy=excluded.strategy, status=excluded.status, cost=excluded.cost, attempts=excluded.attempts, startedAt=excluded.startedAt, endedAt=excluded.endedAt, level=excluded.level, levelSource=excluded.levelSource`,
        [t.id, t.combo, t.strategy, t.status, t.cost, stringifyJson(t.attempts), t.startedAt, t.endedAt, t.level, t.levelSource],
      );
    }
    pruneSqlite(db);
  });
  return t;
}

export async function listRecentComboTraces(limit = MAX_ROWS) {
  const safeLimit = Math.max(1, Math.min(MAX_ROWS, Number(limit) || MAX_ROWS));
  if (remoteConfigured()) {
    if (isPostgresEnabled()) {
      const res = await pgQuery(
        `SELECT * FROM "comboTraces" ORDER BY "startedAt" DESC, id DESC LIMIT $1`,
        [safeLimit],
      );
      if (res?.rows) {
        markBackendSuccess("comboTraces", "postgres");
        if (res.rows.length) return res.rows.map(rowToTrace);
      }
    }
    if (supabaseEnabled()) {
      try {
        const rows = await supaGet("comboTraces", `select=*&order=started_at.desc&limit=${safeLimit}`);
        if (Array.isArray(rows) && rows.length) return rows.map(rowToTrace);
      } catch { /* fall through to legacy SQLite during transition */ }
    }
  }
  const db = await getAdapter();
  const rows = db.all(`SELECT * FROM comboTraces ORDER BY CAST(startedAt AS INTEGER) DESC, id DESC LIMIT ?`, [safeLimit]);
  return rows.map(rowToTrace);
}

export const __test__ = { MAX_ROWS, normalizeStartedAt, rowToTrace };
