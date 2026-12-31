export async function register() {
  if (process.env.NEXT_PHASE === "phase-production-build") return;
  if (process.env.NEXT_RUNTIME === "nodejs") {
    const { initConsoleLogCapture } = await import("@/lib/consoleLogBuffer");
    initConsoleLogCapture();

    // Server-only: lets capabilities.js read the synced catalog without pulling
    // node:fs into the dashboard's browser bundle.
    const { installCatalogSource } = await import("open-sse/providers/catalogOverride.js");
    await installCatalogSource();

    const { startModelCatalogSync } = await import("@/lib/modelCatalog/sync.js");
    startModelCatalogSync();

    try {
      const { startStorageWorker } = await import("@/lib/db/storage/worker.js");
      startStorageWorker();
    } catch (e) {
      console.warn("[StorageWorker] Failed to start", e?.message || e);
    }

    try {
      const { getSettings } = await import("@/lib/localDb");
      const { applyResponseCacheSettings } = await import("open-sse/config/responseCacheConfig.js");
      const { applyActiveResponseCacheStore } = await import("@/lib/cache/selectResponseCacheStore.js");
      const settings = await getSettings();
      applyResponseCacheSettings(settings);
      applyActiveResponseCacheStore();

      const { installDelegationAlertSink } = await import("open-sse/services/delegationDetector.js");
      const { createDelegationAlert, pruneOldDelegationAlerts } = await import("@/lib/db/repos/delegationAlertsRepo.js");
      const { fireAgentAutomation } = await import("@/lib/agentRunner/automations.js");
      installDelegationAlertSink(async (record, ctx, cfg) => {
        await createDelegationAlert({
          ...record,
          modelAgentRunId: record.modelAgentRunId || ctx?.modelAgentRunId || null,
        });
        if (cfg?.fireAutomation) {
          await fireAgentAutomation("delegation-alert", {
            alertType: record.alertType,
            sessionKey: record.sessionKey,
            summary: record.summary,
            targets: (record.affectedTargets || []).join(", "),
          });
        }
      });
      pruneOldDelegationAlerts(settings?.delegationMonitor?.retentionDays || 14).catch(() => {});

      try {
        const { startWorkflowScheduler } = await import("@/lib/agentRunner/workflowScheduler.js");
        startWorkflowScheduler();
      } catch (e) {
        console.warn('[WorkflowScheduler] Failed to start', e?.message || e);
      }

    } catch {}
  }
}
