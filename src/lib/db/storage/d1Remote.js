// Entity-level Cloudflare D1 offload wrapper mirroring storage/remote.js.
// Reports health/backoff state to resolver.js for backend "d1".

import { d1Query } from "../d1Rest.js";
import { markBackendError, markBackendSuccess, physicalTable } from "./resolver.js";
import { fromSnakeRow, toSnakeRow } from "./mapping.js";

function tableFor(entity) {
  return physicalTable(entity, "d1");
}

export function d1Table(entity) {
  return tableFor(entity);
}

export async function d1Exec(entity, sql, params = []) {
  try {
    const res = await d1Query(sql, params);
    markBackendSuccess(entity, "d1");
    return res;
  } catch (err) {
    markBackendError(entity, "d1", err);
    throw err;
  }
}

export async function d1Select(entity, { whereSql = "", params = [], orderBy = "", limit = 100 } = {}) {
  const table = tableFor(entity);
  const clamped = Math.min(Math.max(Number(limit) || 100, 1), 1000);
  const parts = [`SELECT * FROM ${table}`];
  if (whereSql) parts.push(`WHERE ${whereSql}`);
  if (orderBy) parts.push(`ORDER BY ${orderBy}`);
  parts.push(`LIMIT ?`);
  const res = await d1Exec(entity, parts.join(" "), [...params, clamped]);
  const rows = Array.isArray(res?.results) ? res.results : [];
  return rows.map(fromSnakeRow);
}

export async function d1UpsertRow(entity, row, conflictCols = []) {
  const table = tableFor(entity);
  const mapped = toSnakeRow(row);
  const cols = Object.keys(mapped);
  if (cols.length === 0) return null;

  const placeholders = cols.map(() => "?").join(", ");
  const values = cols.map((c) => mapped[c]);

  let sql = `INSERT INTO ${table} (${cols.join(", ")}) VALUES (${placeholders})`;
  if (Array.isArray(conflictCols) && conflictCols.length > 0) {
    const updates = cols
      .filter((c) => !conflictCols.includes(c))
      .map((c) => `${c} = excluded.${c}`);
    sql += updates.length > 0
      ? ` ON CONFLICT(${conflictCols.join(", ")}) DO UPDATE SET ${updates.join(", ")}`
      : ` ON CONFLICT(${conflictCols.join(", ")}) DO NOTHING`;
  }

  return d1Exec(entity, sql, values);
}
