// Hourly per-instruction attribution counters.
import { getAdapter } from "../driver.js";
import { isPostgresEnabled, pgQuery } from "../postgres.js";
import { supabaseEnabled } from "../supabaseRest.js";
import { isBackendBackedOff, markBackendError, markBackendSuccess } from "../storage/resolver.js";
import { enqueueOutbox, registerOutboxHandler } from "../storage/outbox.js";
import { counterRemoteAvailable, counterRemoteEnv } from "../storage/hourlyCounter.js";
import { supaGet, supaRpc } from "../storage/remote.js";

const hourOf = (ms = Date.now()) => new Date(Math.floor(ms / 3600000) * 3600000).toISOString();
const ENTITY = "promptInstructionHourly";

async function sendRemote({ hour, instructionId, count }) {
  if (isPostgresEnabled() && !isBackendBackedOff(ENTITY, "postgres")) {
    try {
      const res = await pgQuery(
        `INSERT INTO "promptInstructionHourly"(hour, "instructionId", total) VALUES($1,$2,$3)
         ON CONFLICT(hour, "instructionId") DO UPDATE SET total = "promptInstructionHourly".total + EXCLUDED.total`,
        [hour, instructionId, count],
      );
      if (!res) throw new Error("postgres promptInstructionHourly write failed");
      markBackendSuccess(ENTITY, "postgres");
      return;
    } catch (err) {
      markBackendError(ENTITY, "postgres", err);
      if (!supabaseEnabled()) throw err;
    }
  }
  if (supabaseEnabled()) {
    await supaRpc(ENTITY, "prompt_instruction_hourly_inc", { p_hour: hour, p_instruction_id: instructionId, p_count: count });
    return;
  }
  throw new Error("no remote backend configured");
}

registerOutboxHandler(ENTITY, async (payload) => { await sendRemote(payload); });

function writeSqlite(rows) {
  return getAdapter().then((a) => {
    a.transaction(() => {
      for (const { hour, instructionId, count } of rows) {
        a.run(
          `INSERT INTO promptInstructionHourly(hour, instructionId, total) VALUES(?,?,?)
           ON CONFLICT(hour, instructionId) DO UPDATE SET total = total + excluded.total`,
          [hour, instructionId, count],
        );
      }
    });
  }).catch(() => {});
}

/** Attribute one request to each named prompt instruction that was injected. */
export function bumpPromptInstructions(ids) {
  if (!Array.isArray(ids) || ids.length === 0) return;
  const hour = hourOf();
  const rows = ids.map((id) => ({ hour, instructionId: String(id), count: 1 }));
  if (!counterRemoteEnv()) { writeSqlite(rows); return; }
  if (!counterRemoteAvailable(ENTITY)) {
    writeSqlite(rows);
    for (const payload of rows) enqueueOutbox({ entity: ENTITY, op: "inc", rowKey: `${payload.hour}|${payload.instructionId}|${Date.now()}-${Math.random().toString(36).slice(2, 8)}`, payload }).catch(() => {});
    return;
  }
  for (const payload of rows) {
    sendRemote(payload).catch(async (err) => {
      markBackendError(ENTITY, isPostgresEnabled() ? "postgres" : "supabase", err);
      writeSqlite([payload]);
      enqueueOutbox({ entity: ENTITY, op: "inc", rowKey: `${payload.hour}|${payload.instructionId}|${Date.now()}-${Math.random().toString(36).slice(2, 8)}`, payload }).catch(() => {});
    });
  }
}

/** Requests per instruction over the last `hours` whole-hour buckets (current included). */
export async function promptInstructionStats(hours = 24) {
  const h = Math.min(Math.max(Number(hours) || 24, 1), 24 * 90);
  const since = hourOf(Date.now() - (h - 1) * 3600000);
  if (isPostgresEnabled()) {
    try {
      const res = await pgQuery(`SELECT "instructionId", SUM(total) AS total FROM "promptInstructionHourly" WHERE hour >= $1 GROUP BY "instructionId"`, [since]);
      if (res?.rows) return Object.fromEntries(res.rows.map((r) => [r.instructionId, Number(r.total) || 0]));
    } catch { /* fall through */ }
  }
  try {
    if (counterRemoteAvailable(ENTITY)) {
      const rows = await supaGet("promptInstructionHourly", `select=instruction_id,total&hour=gte.${encodeURIComponent(since)}`);
      if (Array.isArray(rows)) {
        const agg = {};
        for (const r of rows) {
          const id = r.instructionId ?? r.instruction_id;
          agg[id] = (agg[id] || 0) + (Number(r.total) || 0);
        }
        return agg;
      }
    }
  } catch { /* fall through */ }
  const a = await getAdapter();
  const rows = a.all(`SELECT instructionId, SUM(total) AS total FROM promptInstructionHourly WHERE hour >= ? GROUP BY instructionId`, [since]);
  return Object.fromEntries(rows.map((r) => [r.instructionId, Number(r.total) || 0]));
}
