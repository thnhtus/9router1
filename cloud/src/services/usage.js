import * as log from "../utils/logger.js";

const DEFAULT_USAGE_RETENTION_DAYS = 30;

/**
 * Convert a timestamp/Date to UTC ISO hourly bucket string (YYYY-MM-DDTHH:00:00Z).
 */
export function toBucketHour(timestamp = Date.now()) {
  const d = timestamp instanceof Date ? timestamp : new Date(timestamp);
  const safe = Number.isNaN(d.getTime()) ? new Date() : d;
  const iso = safe.toISOString();
  return `${iso.slice(0, 13)}:00:00Z`;
}

/**
 * Fail-open atomic hourly usage rollup upsert into D1 `usage_hourly`.
 * Never throws so LLM proxy responses are never impacted by D1 issues.
 */
export async function recordUsageHourly(
  env,
  {
    machineId,
    provider = "unknown",
    model = "unknown",
    isError = false,
    promptTokens = 0,
    completionTokens = 0,
    timestamp = Date.now(),
  } = {}
) {
  if (!env?.DB || !machineId) return { ok: false, skipped: true };

  const bucketHour = toBucketHour(timestamp);
  const now = new Date().toISOString();
  const errInc = isError ? 1 : 0;
  const pTok = Math.max(0, Number(promptTokens) || 0);
  const cTok = Math.max(0, Number(completionTokens) || 0);

  try {
    await env.DB.prepare(`
      INSERT INTO usage_hourly (
        machineId, bucketHour, provider, model,
        requests, errors, promptTokens, completionTokens, updatedAt
      )
      VALUES (?, ?, ?, ?, 1, ?, ?, ?, ?)
      ON CONFLICT(machineId, bucketHour, provider, model) DO UPDATE SET
        requests = requests + 1,
        errors = errors + excluded.errors,
        promptTokens = promptTokens + excluded.promptTokens,
        completionTokens = completionTokens + excluded.completionTokens,
        updatedAt = excluded.updatedAt
    `)
      .bind(machineId, bucketHour, String(provider), String(model), errInc, pTok, cTok, now)
      .run();

    return { ok: true, bucketHour };
  } catch (err) {
    log.warn("USAGE", `Failed to record usage_hourly: ${err?.message || err}`);
    return { ok: false, error: String(err?.message || err) };
  }
}

/**
 * Query compact hourly usage buckets for a machine.
 */
export async function getUsageHourly(env, machineId, { from, to, limit = 500 } = {}) {
  if (!env?.DB || !machineId) return [];

  const clauses = ["machineId = ?"];
  const params = [machineId];

  if (from) {
    clauses.push("bucketHour >= ?");
    params.push(String(from));
  }
  if (to) {
    clauses.push("bucketHour <= ?");
    params.push(String(to));
  }

  const clampedLimit = Math.min(Math.max(Number(limit) || 500, 1), 2000);
  params.push(clampedLimit);

  const sql = `
    SELECT machineId, bucketHour, provider, model, requests, errors, promptTokens, completionTokens, updatedAt
    FROM usage_hourly
    WHERE ${clauses.join(" AND ")}
    ORDER BY bucketHour DESC
    LIMIT ?
  `;

  const res = await env.DB.prepare(sql).bind(...params).all();
  return Array.isArray(res?.results) ? res.results : [];
}

/**
 * Prune expired usage_hourly buckets.
 */
export async function cleanupUsageHourly(env, retentionDays = DEFAULT_USAGE_RETENTION_DAYS) {
  if (!env?.DB) return 0;
  const days = Math.max(1, Number(retentionDays) || DEFAULT_USAGE_RETENTION_DAYS);
  const cutoffHour = toBucketHour(Date.now() - days * 24 * 60 * 60 * 1000);
  const res = await env.DB.prepare("DELETE FROM usage_hourly WHERE bucketHour < ?")
    .bind(cutoffHour)
    .run();
  return res?.meta?.changes || 0;
}
