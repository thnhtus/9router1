// Hourly per-instruction attribution counters (see promptInstructionHourly in
// schema.js). Kept forever, small rows, so stats survive restarts. Fire-and-
// forget: stats must never break the request path.

import { getAdapter } from "../driver.js";
import { isPostgresEnabled, pgQuery } from "../postgres.js";
import { supabaseEnabled, supabaseInsert, supabaseGet } from "../supabaseRest.js";

const hourOf = (ms = Date.now()) => new Date(Math.floor(ms / 3600000) * 3600000).toISOString();

/**
 * Attribute one request to each named prompt instruction that was injected.
 * @param {string[]} ids matched instruction ids
 */
export function bumpPromptInstructions(ids) {
  if (!Array.isArray(ids) || ids.length === 0) return;
  const hour = hourOf();
  if (isPostgresEnabled()) {
    (async () => {
      for (const id of ids) {
        await pgQuery(
          `INSERT INTO "promptInstructionHourly"(hour, "instructionId", total) VALUES($1,$2,1)
           ON CONFLICT(hour, "instructionId") DO UPDATE SET total = "promptInstructionHourly".total + 1`,
          [hour, String(id)],
        );
      }
    })().catch(() => { /* stats must not break requests */ });
    return;
  }
  if (supabaseEnabled()) {
    (async () => {
      await supabaseInsert("promptInstructionHourly", ids.map((id) => ({
        hour, instructionId: String(id), total: 1,
      })), { onConflict: "hour,instructionId", resolution: "merge-duplicates" });
    })().catch(() => { /* stats must not break requests */ });
    return;
  }
  getAdapter().then((a) => {
    a.transaction(() => {
      for (const id of ids) {
        a.run(
          `INSERT INTO promptInstructionHourly(hour, instructionId, total) VALUES(?,?,1)
           ON CONFLICT(hour, instructionId) DO UPDATE SET total = total + 1`,
          [hour, String(id)],
        );
      }
    });
  }).catch(() => { /* stats must not break requests */ });
}

/** Requests per instruction over the last `hours` whole-hour buckets (current included). */
export async function promptInstructionStats(hours = 24) {
  const h = Math.min(Math.max(Number(hours) || 24, 1), 24 * 90);
  const since = hourOf(Date.now() - (h - 1) * 3600000);
  if (isPostgresEnabled()) {
    try {
      const res = await pgQuery(
        `SELECT "instructionId", SUM(total) AS total FROM "promptInstructionHourly" WHERE hour >= $1 GROUP BY "instructionId"`,
        [since]
      );
      if (res?.rows) return Object.fromEntries(res.rows.map((r) => [r.instructionId, Number(r.total) || 0]));
    } catch {
      // fall through
    }
  }
  if (supabaseEnabled()) {
    try {
      const rows = await supabaseGet("promptInstructionHourly", `select=instructionId,total&hour=gte.${encodeURIComponent(since)}`);
      if (Array.isArray(rows)) {
        const agg = {};
        for (const r of rows) agg[r.instructionId] = (agg[r.instructionId] || 0) + (Number(r.total) || 0);
        return agg;
      }
    } catch {
      // fall through
    }
  }
  const a = await getAdapter();
  const rows = a.all(
    `SELECT instructionId, SUM(total) AS total FROM promptInstructionHourly WHERE hour >= ? GROUP BY instructionId`,
    [since],
  );
  return Object.fromEntries(rows.map((r) => [r.instructionId, Number(r.total) || 0]));
}
