export const ACTIVE_RUN_STATUS_SQL = "'queued','running','soft_interrupting'";
const FAILED_RUN_STATUS_SQL = "'failed','timeout','error'";

/**
 * Aggregate run counts (and optional token sum) across the full table using SQL
 * so summaries are never truncated by row-list limits.
 */
export function queryRunSummary(db, table, { cutoffIso = null, tokenCol = null } = {}) {
  const inPeriod = cutoffIso ? "createdAt >= ?" : "1=1";
  const tokenExpr = tokenCol
    ? `COALESCE(SUM(CASE WHEN ${inPeriod} THEN COALESCE(${tokenCol}, 0) ELSE 0 END), 0)`
    : "0";
  const bindCount = tokenCol ? 4 : 3;
  const params = cutoffIso ? Array(bindCount).fill(cutoffIso) : [];
  const row = db.get(
    `SELECT
      COALESCE(SUM(CASE WHEN ${inPeriod} THEN 1 ELSE 0 END), 0) AS total,
      COALESCE(SUM(CASE WHEN status IN (${ACTIVE_RUN_STATUS_SQL}) THEN 1 ELSE 0 END), 0) AS active,
      COALESCE(SUM(CASE WHEN ${inPeriod} AND status = 'succeeded' THEN 1 ELSE 0 END), 0) AS succeeded,
      COALESCE(SUM(CASE WHEN ${inPeriod} AND status IN (${FAILED_RUN_STATUS_SQL}) THEN 1 ELSE 0 END), 0) AS failed,
      ${tokenExpr} AS tokens
    FROM ${table}`,
    params,
  );
  return {
    total: Number(row?.total || 0),
    active: Number(row?.active || 0),
    succeeded: Number(row?.succeeded || 0),
    failed: Number(row?.failed || 0),
    tokens: Number(row?.tokens || 0),
  };
}
