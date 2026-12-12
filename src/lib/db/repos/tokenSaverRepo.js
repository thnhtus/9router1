import { getAdapter } from "../driver.js";
import { isPostgresEnabled, pgQuery } from "../postgres.js";
import { supabaseEnabled, supabaseInsert } from "../supabaseRest.js";

// Hourly token-saver counters (see tokenSaverHourly in schema.js). Kept forever,
// small rows, so stats survive restarts and the requestDetails cap. Fire-and-forget:
// stats must never break the request path.

const hourOf = (ms = Date.now()) => new Date(Math.floor(ms / 3600000) * 3600000).toISOString();

export function bumpTokenSaverHourly({
  level = "",
  lossyApplied = 0,
  lossyBlocked = 0,
  lossyOff = 0,
  rtkHits = 0,
  headroomSaved = 0,
  caveman = 0,
  pxpipe = 0,
  custom = 0,
  ponytail = 0,
}) {
  if (isPostgresEnabled()) {
    pgQuery(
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
      [hourOf(), level || "", lossyApplied, lossyBlocked, lossyOff, rtkHits, headroomSaved, caveman, pxpipe, custom, ponytail],
    ).catch(() => { /* stats must not break requests */ });
    return;
  }
  if (supabaseEnabled()) {
    supabaseInsert("tokenSaverHourly", [{
      hour: hourOf(), level: level || "", total: 1,
      lossyApplied, lossyBlocked, lossyOff, rtkHits, headroomSaved, caveman, pxpipe, custom, ponytail,
    }], { onConflict: "hour,level", resolution: "merge-duplicates" })
      .catch(() => { /* stats must not break requests */ });
    return;
  }
  getAdapter().then((a) => {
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
      [hourOf(), level || "", lossyApplied, lossyBlocked, lossyOff, rtkHits, headroomSaved, caveman, pxpipe, custom, ponytail],
    );
  }).catch(() => { /* stats must not break requests */ });
}

/** Aggregates over the last `hours` (whole hour buckets, current included). */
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
        const num = (k) => Number(row[k] || 0);
        return {
          hours,
          summary: { total: num("total"), lossyApplied: num("lossyApplied"), lossyBlocked: num("lossyBlocked"), lossyOff: num("lossyOff"), rtkHits: num("rtkHits"), headroomSaved: num("headroomSaved") },
          byLevel: levelRes.rows,
          timeline: timelineRes.rows,
        };
      }
    } catch {
      // fall through
    }
  }
  const a = await getAdapter();
  const summary = a.get(
    `SELECT SUM(total) AS total, SUM(lossyApplied) AS lossyApplied, SUM(lossyBlocked) AS lossyBlocked,
            SUM(lossyOff) AS lossyOff, SUM(rtkHits) AS rtkHits, SUM(headroomSaved) AS headroomSaved
     FROM tokenSaverHourly WHERE hour >= ?`,
    [since],
  ) || {};

  const byLevel = a.all(
    `SELECT level, SUM(total) AS total, SUM(lossyApplied) AS lossyApplied, SUM(lossyBlocked) AS lossyBlocked,
            SUM(lossyOff) AS lossyOff, SUM(rtkHits) AS rtkHits, SUM(headroomSaved) AS headroomSaved
     FROM tokenSaverHourly WHERE hour >= ? GROUP BY level ORDER BY level`,
    [since],
  );

  const timeline = a.all(
    `SELECT substr(hour, 1, 10) AS date, SUM(total) AS total, SUM(lossyApplied) AS lossyApplied,
            SUM(lossyBlocked) AS lossyBlocked, SUM(headroomSaved) AS headroomSaved
     FROM tokenSaverHourly WHERE hour >= ? GROUP BY substr(hour, 1, 10) ORDER BY date`,
    [since],
  );

  const num = (k) => Number(summary[k] || 0);
  return {
    hours,
    summary: {
      total: num("total"),
      lossyApplied: num("lossyApplied"),
      lossyBlocked: num("lossyBlocked"),
      lossyOff: num("lossyOff"),
      rtkHits: num("rtkHits"),
      headroomSaved: num("headroomSaved"),
    },
    byLevel,
    timeline,
  };
}
