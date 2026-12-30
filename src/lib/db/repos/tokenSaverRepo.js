import { getAdapter } from "../driver.js";
import { isPostgresEnabled, pgQuery } from "../postgres.js";
import { supabaseEnabled } from "../supabaseRest.js";
import { isBackendBackedOff, markBackendError, markBackendSuccess } from "../storage/resolver.js";
import { enqueueOutbox, registerOutboxHandler } from "../storage/outbox.js";
import { counterRemoteAvailable, counterRemoteEnv } from "../storage/hourlyCounter.js";
import { supaGet, supaRpc } from "../storage/remote.js";

const hourOf = (ms = Date.now()) => new Date(Math.floor(ms / 3600000) * 3600000).toISOString();
const ENTITY = "tokenSaverHourly";

function normalizeDeltas(d) {
  return {
    total: 1,
    lossyApplied: Number(d.lossyApplied) || 0, lossyBlocked: Number(d.lossyBlocked) || 0,
    lossyOff: Number(d.lossyOff) || 0, rtkHits: Number(d.rtkHits) || 0,
    headroomSaved: Number(d.headroomSaved) || 0, caveman: Number(d.caveman) || 0,
    pxpipe: Number(d.pxpipe) || 0, custom: Number(d.custom) || 0,
    ponytail: Number(d.ponytail) || 0,
  };
}

async function sendRemote({ hour, level, deltas }) {
  if (isPostgresEnabled() && !isBackendBackedOff(ENTITY, "postgres")) {
    try {
      const res = await pgQuery(
        `INSERT INTO "tokenSaverHourly"(hour, level, total, "lossyApplied", "lossyBlocked", "lossyOff", "rtkHits", "headroomSaved", caveman, pxpipe, custom, ponytail)
         VALUES($1,$2,1,$3,$4,$5,$6,$7,$8,$9,$10,$11)
         ON CONFLICT(hour, level) DO UPDATE SET
           total = "tokenSaverHourly".total + 1,
           "lossyApplied" = "tokenSaverHourly"."lossyApplied" + EXCLUDED."lossyApplied",
           "lossyBlocked" = "tokenSaverHourly"."lossyBlocked" + EXCLUDED."lossyBlocked",
           "lossyOff" = "tokenSaverHourly"."lossyOff" + EXCLUDED."lossyOff",
           "rtkHits" = "tokenSaverHourly"."rtkHits" + EXCLUDED."rtkHits",
           "headroomSaved" = "tokenSaverHourly"."headroomSaved" + EXCLUDED."headroomSaved",
           caveman = "tokenSaverHourly".caveman + EXCLUDED.caveman,
           pxpipe = "tokenSaverHourly".pxpipe + EXCLUDED.pxpipe,
           custom = "tokenSaverHourly".custom + EXCLUDED.custom,
           ponytail = "tokenSaverHourly".ponytail + EXCLUDED.ponytail`,
        [hour, level, deltas.lossyApplied, deltas.lossyBlocked, deltas.lossyOff, deltas.rtkHits, deltas.headroomSaved, deltas.caveman, deltas.pxpipe, deltas.custom, deltas.ponytail],
      );
      if (!res) throw new Error("postgres tokenSaverHourly write failed");
      markBackendSuccess(ENTITY, "postgres");
      return;
    } catch (err) {
      markBackendError(ENTITY, "postgres", err);
      if (!supabaseEnabled()) throw err;
    }
  }
  if (supabaseEnabled()) {
    await supaRpc(ENTITY, "token_saver_hourly_inc", { p_hour: hour, p_level: level, p_deltas: deltas });
    return;
  }
  throw new Error("no remote backend configured");
}

registerOutboxHandler(ENTITY, async (payload) => {
  await sendRemote(payload);
});

function writeSqlite(hour, level, deltas) {
  return getAdapter().then((a) => {
    a.run(
      `INSERT INTO tokenSaverHourly(hour, level, total, lossyApplied, lossyBlocked, lossyOff, rtkHits, headroomSaved, caveman, pxpipe, custom, ponytail)
       VALUES(?, ?, 1, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(hour, level) DO UPDATE SET
         total = total + 1,
         lossyApplied = lossyApplied + excluded.lossyApplied,
         lossyBlocked = lossyBlocked + excluded.lossyBlocked,
         lossyOff = lossyOff + excluded.lossyOff,
         rtkHits = rtkHits + excluded.rtkHits,
         headroomSaved = headroomSaved + excluded.headroomSaved,
         caveman = caveman + excluded.caveman,
         pxpipe = pxpipe + excluded.pxpipe,
         custom = custom + excluded.custom,
         ponytail = ponytail + excluded.ponytail`,
      [hour, level, deltas.lossyApplied, deltas.lossyBlocked, deltas.lossyOff, deltas.rtkHits, deltas.headroomSaved, deltas.caveman, deltas.pxpipe, deltas.custom, deltas.ponytail],
    );
  }).catch(() => {});
}

export function bumpTokenSaverHourly(opts = {}) {
  const hour = hourOf();
  const level = opts.level || "";
  const deltas = normalizeDeltas(opts);
  if (counterRemoteEnv()) {
    const payload = { hour, level, deltas };
    const fallback = async (err) => {
      if (err) markBackendError(ENTITY, isPostgresEnabled() ? "postgres" : "supabase", err);
      await writeSqlite(hour, level, deltas);
      enqueueOutbox({ entity: ENTITY, op: "inc", rowKey: `${hour}|${level}|${Date.now()}-${Math.random().toString(36).slice(2, 8)}`, payload }).catch(() => {});
    };
    if (!counterRemoteAvailable(ENTITY)) {
      fallback(null);
      return;
    }
    sendRemote(payload).catch((err) => { fallback(err); });
    return;
  }
  writeSqlite(hour, level, deltas);
}

function num(r, k, alt) {
  const v = r?.[k] ?? (alt ? r?.[alt] : undefined);
  return Number(v || 0);
}
function shapeRow(r) {
  return {
    level: r.level, total: num(r, "total"), lossyApplied: num(r, "lossyApplied", "lossy_applied"),
    lossyBlocked: num(r, "lossyBlocked", "lossy_blocked"), lossyOff: num(r, "lossyOff", "lossy_off"),
    rtkHits: num(r, "rtkHits", "rtk_hits"), headroomSaved: num(r, "headroomSaved", "headroom_saved"),
  };
}

/** Aggregates over the last `hours` whole-hour buckets (current included). */
export async function tokenSaverStats(hours = 24) {
  const since = hourOf(Date.now() - (hours - 1) * 3600000);
  if (isPostgresEnabled()) {
    try {
      const summaryRes = await pgQuery(
        `SELECT SUM(total) AS total, SUM("lossyApplied") AS "lossyApplied", SUM("lossyBlocked") AS "lossyBlocked",
                SUM("lossyOff") AS "lossyOff", SUM("rtkHits") AS "rtkHits", SUM("headroomSaved") AS "headroomSaved"
         FROM "tokenSaverHourly" WHERE hour >= $1`, [since]
      );
      const levelRes = await pgQuery(
        `SELECT level, SUM(total) AS total, SUM("lossyApplied") AS "lossyApplied", SUM("lossyBlocked") AS "lossyBlocked",
                SUM("lossyOff") AS "lossyOff", SUM("rtkHits") AS "rtkHits", SUM("headroomSaved") AS "headroomSaved"
         FROM "tokenSaverHourly" WHERE hour >= $1 GROUP BY level ORDER BY level`, [since]
      );
      const timelineRes = await pgQuery(
        `SELECT substr(hour, 1, 10) AS date, SUM(total) AS total, SUM("lossyApplied") AS "lossyApplied",
                SUM("lossyBlocked") AS "lossyBlocked", SUM("headroomSaved") AS "headroomSaved"
         FROM "tokenSaverHourly" WHERE hour >= $1 GROUP BY substr(hour, 1, 10) ORDER BY date`, [since]
      );
      if (summaryRes?.rows && levelRes?.rows && timelineRes?.rows) {
        const row = summaryRes.rows[0] || {};
        return {
          hours,
          summary: { total: num(row, "total"), lossyApplied: num(row, "lossyApplied"), lossyBlocked: num(row, "lossyBlocked"), lossyOff: num(row, "lossyOff"), rtkHits: num(row, "rtkHits"), headroomSaved: num(row, "headroomSaved") },
          byLevel: levelRes.rows,
          timeline: timelineRes.rows,
        };
      }
    } catch { /* fall through */ }
  }
  try {
    if (counterRemoteAvailable(ENTITY)) {
      const rows = await supaGet("tokenSaverHourly", `select=*&hour=gte.${encodeURIComponent(since)}`);
      if (Array.isArray(rows)) {
        const summary = { total: 0, lossyApplied: 0, lossyBlocked: 0, lossyOff: 0, rtkHits: 0, headroomSaved: 0 };
        const levels = new Map();
        const timeline = new Map();
        for (const r of rows) {
          const s = shapeRow(r);
          summary.total += s.total; summary.lossyApplied += s.lossyApplied; summary.lossyBlocked += s.lossyBlocked;
          summary.lossyOff += s.lossyOff; summary.rtkHits += s.rtkHits; summary.headroomSaved += s.headroomSaved;
          const lv = levels.get(s.level) || { level: s.level, total: 0, lossyApplied: 0, lossyBlocked: 0, lossyOff: 0, rtkHits: 0, headroomSaved: 0 };
          lv.total += s.total; lv.lossyApplied += s.lossyApplied; lv.lossyBlocked += s.lossyBlocked; lv.lossyOff += s.lossyOff; lv.rtkHits += s.rtkHits; lv.headroomSaved += s.headroomSaved;
          levels.set(s.level, lv);
          const date = String(r.hour || "").slice(0, 10);
          const tl = timeline.get(date) || { date, total: 0, lossyApplied: 0, lossyBlocked: 0, headroomSaved: 0 };
          tl.total += s.total; tl.lossyApplied += s.lossyApplied; tl.lossyBlocked += s.lossyBlocked; tl.headroomSaved += s.headroomSaved;
          timeline.set(date, tl);
        }
        return { hours, summary, byLevel: [...levels.values()].sort((a, b) => String(a.level).localeCompare(String(b.level))), timeline: [...timeline.values()].sort((a, b) => a.date.localeCompare(b.date)) };
      }
    }
  } catch { /* fall through */ }
  const a = await getAdapter();
  const summary = a.get(
    `SELECT SUM(total) AS total, SUM(lossyApplied) AS lossyApplied, SUM(lossyBlocked) AS lossyBlocked,
            SUM(lossyOff) AS lossyOff, SUM(rtkHits) AS rtkHits, SUM(headroomSaved) AS headroomSaved
     FROM tokenSaverHourly WHERE hour >= ?`, [since],
  ) || {};
  const byLevel = a.all(
    `SELECT level, SUM(total) AS total, SUM(lossyApplied) AS lossyApplied, SUM(lossyBlocked) AS lossyBlocked,
            SUM(lossyOff) AS lossyOff, SUM(rtkHits) AS rtkHits, SUM(headroomSaved) AS headroomSaved
     FROM tokenSaverHourly WHERE hour >= ? GROUP BY level ORDER BY level`, [since],
  );
  const timeline = a.all(
    `SELECT substr(hour, 1, 10) AS date, SUM(total) AS total, SUM(lossyApplied) AS lossyApplied,
            SUM(lossyBlocked) AS lossyBlocked, SUM(headroomSaved) AS headroomSaved
     FROM tokenSaverHourly WHERE hour >= ? GROUP BY substr(hour, 1, 10) ORDER BY date`, [since],
  );
  return { hours, summary: { total: num(summary, "total"), lossyApplied: num(summary, "lossyApplied"), lossyBlocked: num(summary, "lossyBlocked"), lossyOff: num(summary, "lossyOff"), rtkHits: num(summary, "rtkHits"), headroomSaved: num(summary, "headroomSaved") }, byLevel, timeline };
}
