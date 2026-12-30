import * as log from "../utils/logger.js";
import { cleanupUsageHourly } from "../services/usage.js";

const RETENTION_DAYS = 7;
const USAGE_RETENTION_DAYS = 30;

/**
 * Cleanup old machine data, orphan provider rows, and expired usage rollups from D1.
 * Runs daily via cron trigger.
 */
export async function handleCleanup(env) {
  const cutoffDate = new Date(Date.now() - RETENTION_DAYS * 24 * 60 * 60 * 1000).toISOString();

  log.info("CLEANUP", `Deleting records older than ${cutoffDate}`);

  try {
    // Only delete expired providers or true orphans (no parent machine row at all).
    // A machine whose provider was refreshed recently stays alive even if machines.updatedAt is older.
    const providerResult = await env.DB.prepare(
      `DELETE FROM machine_providers
       WHERE updatedAt < ?
          OR machineId NOT IN (SELECT machineId FROM machines)`
    )
      .bind(cutoffDate)
      .run();

    const machineResult = await env.DB.prepare(
      `DELETE FROM machines
       WHERE updatedAt < ?
         AND machineId NOT IN (SELECT machineId FROM machine_providers)`
    )
      .bind(cutoffDate)
      .run();

    const usageDeleted = await cleanupUsageHourly(env, env?.USAGE_RETENTION_DAYS || USAGE_RETENTION_DAYS);

    const deleted = machineResult?.meta?.changes || 0;
    const deletedProviders = providerResult?.meta?.changes || 0;

    log.info("CLEANUP", `Deleted ${deleted} machines, ${deletedProviders} providers, ${usageDeleted} usage buckets`);

    return {
      success: true,
      deleted,
      deletedProviders,
      deletedUsageBuckets: usageDeleted,
      cutoffDate
    };
  } catch (error) {
    log.error("CLEANUP", error.message);
    return {
      success: false,
      error: error.message
    };
  }
}
