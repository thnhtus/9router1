import { isPostgresEnabled, pgQuery } from "../postgres.js";
import { supabaseEnabled } from "../supabaseRest.js";
import { isOffloadEnabled, markBackendError, markBackendSuccess, resolveBackend, physicalTable } from "./resolver.js";
import { supaUpsert } from "./remote.js";
import { camelToSnake, fromSnakeRow, toSnakeRow } from "./mapping.js";
import { registerOutboxHandler } from "./outbox.js";

export function counterRemoteEnv() {
  return isOffloadEnabled() && (isPostgresEnabled() || supabaseEnabled());
}
export function counterRemoteAvailable(entity) {
  return counterRemoteEnv() && resolveBackend(entity) !== "sqlite";
}

export async function upsertAbsoluteRemote(entity, row, conflictCols) {
  if (isPostgresEnabled()) {
    try {
      const table = physicalTable(entity, "postgres");
      const cols = Object.keys(row);
      const conflict = conflictCols.map((c) => `"${c}"`).join(",");
      const sets = cols.filter((c) => !conflictCols.includes(c)).map((c) => `"${c}" = EXCLUDED."${c}"`).join(", ");
      const sql = `INSERT INTO "${table}" (${cols.map((c) => `"${c}"`).join(",")}) VALUES (${cols.map((_, i) => `$${i + 1}`).join(",")}) ON CONFLICT (${conflict}) ${sets ? `DO UPDATE SET ${sets}` : "DO NOTHING"}`;
      const res = await pgQuery(sql, cols.map((c) => {
        const v = row[c];
        return v && typeof v === "object" ? JSON.stringify(v) : v;
      }));
      if (!res) throw new Error(`postgres ${table} upsert failed`);
      markBackendSuccess(entity, "postgres");
      return true;
    } catch (e) {
      markBackendError(entity, "postgres", e);
      if (!supabaseEnabled()) throw e;
    }
  }
  if (supabaseEnabled()) {
    await supaUpsert(entity, [row], {
      onConflict: conflictCols.map(camelToSnake).join(","),
      resolution: "merge-duplicates",
    });
    return true;
  }
  throw new Error("no remote backend configured");
}

export function registerCounterOutboxHandler(entity, conflictCols) {
  registerOutboxHandler(entity, async (payload) => {
    await upsertAbsoluteRemote(entity, payload.row, conflictCols);
  });
}

export { fromSnakeRow, toSnakeRow, isPostgresEnabled, pgQuery, supabaseEnabled, supaUpsert };
