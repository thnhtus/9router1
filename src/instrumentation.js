export async function register() {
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
      const { getSettings } = await import("@/lib/localDb");
      const { applyResponseCacheSettings } = await import("open-sse/config/responseCacheConfig.js");
      const { createResponseCacheStoreAdapter } = await import("@/lib/db/repos/responseCacheRepo.js");
      const { installResponseCacheStore } = await import("open-sse/services/responseCache.js");
      installResponseCacheStore(createResponseCacheStoreAdapter());
      const settings = await getSettings();
      applyResponseCacheSettings(settings);
    } catch {}
  }
}
