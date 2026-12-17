import { getAdapter } from "../driver.js";
import { parseJson, stringifyJson } from "../helpers/jsonCol.js";
import { isPostgresEnabled, pgQuery } from "../postgres.js";
import { supabaseEnabled, supabaseInsert, supabaseGet } from "../supabaseRest.js";

const MAX_ROWS = 100;

function rowToTrace(row) {
  if (!row) return null;
  return {
    id: row.id,
    combo: row.combo,
    strategy: row.strategy,
    status: row.status,
    cost: Number(row.cost) || 0,
    attempts: typeof row.attempts === "string" ? parseJson(row.attempts, []) : (row.attempts || []),
    startedAt: Number(row.startedAt),
    endedAt: row.endedAt == null ? null : Number(row.endedAt),
    level: row.level == null ? null : String(row.level),
    levelSource: row.levelSource ?? row.level_source ?? null,
  };
}

export async function appendComboTrace(trace) {
  const t = {
    combo: trace.combo,
    strategy: trace.strategy,
    status: trace.status,
    cost: trace.cost || 0,
    attempts: Array.isArray(trace.attempts) ? trace.attempts : [],
    startedAt: trace.startedAt ?? Date.now(),
    endedAt: trace.endedAt ?? null,
    level: trace.level ?? null,
    levelSource: trace.levelSource ?? null,
  };

  if (isPostgresEnabled()) {
    try {
      const res = await pgQuery(
        `INSERT INTO "comboTraces"(combo, strategy, status, cost, attempts, "startedAt", "endedAt", level, "levelSource")
         VALUES($1,$2,$3,$4,$5::jsonb,$6,$7,$8,$9) RETURNING *`,
        [t.combo, t.strategy, t.status, t.cost, stringifyJson(t.attempts), t.startedAt, t.endedAt, t.level, t.levelSource]
      );
      if (res?.rows) {
        await pgQuery(
          `DELETE FROM "comboTraces" WHERE id NOT IN (SELECT id FROM "comboTraces" ORDER BY "startedAt" DESC, id DESC LIMIT ${MAX_ROWS})`
        );
        return rowToTrace(res.rows[0]) || t;
      }
    } catch {
      // fall through to SQLite
    }
  }
  if (supabaseEnabled()) {
    try {
      await supabaseInsert("comboTraces", [{
        combo: t.combo, strategy: t.strategy, status: t.status, cost: t.cost,
        attempts: t.attempts, startedAt: t.startedAt, endedAt: t.endedAt,
        level: t.level, levelSource: t.levelSource,
      }], { onConflict: "id", resolution: "ignore-duplicates" });
      return t;
    } catch {
      // fall through to SQLite
    }
  }

  const db = await getAdapter();
  db.transaction(() => {
    db.run(
      `INSERT INTO comboTraces(combo, strategy, status, cost, attempts, startedAt, endedAt, level, levelSource) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [t.combo, t.strategy, t.status, t.cost, stringifyJson(t.attempts), t.startedAt, t.endedAt, t.level, t.levelSource]
    );
    db.run(
      `DELETE FROM comboTraces WHERE id NOT IN (SELECT id FROM comboTraces ORDER BY startedAt DESC, id DESC LIMIT ?)`,
      [MAX_ROWS]
    );
  });
  return t;
}

export async function listRecentComboTraces(limit = MAX_ROWS) {
  const safeLimit = Math.max(1, Math.min(MAX_ROWS, Number(limit) || MAX_ROWS));
  if (isPostgresEnabled()) {
    try {
      const res = await pgQuery(
        `SELECT * FROM "comboTraces" ORDER BY "startedAt" DESC, id DESC LIMIT $1`,
        [safeLimit]
      );
      if (res?.rows) return res.rows.map(rowToTrace);
    } catch {
      // fall through
    }
  }
  if (supabaseEnabled()) {
    try {
      const rows = await supabaseGet("comboTraces", `select=*&order=startedAt.desc&limit=${safeLimit}`);
      if (Array.isArray(rows)) return rows.map(rowToTrace);
    } catch {
      // fall through
    }
  }
  const db = await getAdapter();
  const rows = db.all(`SELECT * FROM comboTraces ORDER BY startedAt DESC, id DESC LIMIT ?`, [safeLimit]);
  return rows.map(rowToTrace);
}
