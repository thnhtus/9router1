import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("../../src/lib/db/storage/outbox.js", () => ({ pendingOutbox: vi.fn(async () => 0) }));
vi.mock("../../src/lib/db/storage/migrationStatus.js", () => ({ getMigrationStatus: vi.fn(async () => ({ status: "verified", entities: {} })) }));
vi.mock("../../src/lib/db/storage/observabilityQueue.js", async (orig) => {
  const real = await orig();
  return { ...real, observabilityStats: () => ({ queueDepth: 0, queueCapacity: 500, queueFallbackCount: 0, queueLastError: null }) };
});

beforeEach(() => {
  delete process.env.DATABASE_URL;
  delete process.env.JEV_SUPABASE_URL;
  delete process.env.JEV_SUPABASE_SECRET_KEY;
  delete process.env.STORAGE_OFFLOAD_ENABLED;
});

describe("storage health", () => {
  it("reports rollback switch and actual backend aliases", async () => {
    process.env.STORAGE_OFFLOAD_ENABLED = "false";
    const { resetStorageState } = await import("../../src/lib/db/storage/resolver.js");
    resetStorageState();
    const { health } = await import("../../src/lib/db/storageBackend.js");
    const h = await health();
    expect(h.offload.enabled).toBe(false);
    expect(h.entities.requestDetails.backend).toBe("sqlite");
    expect(h.heavyTables.usage).toBe("sqlite");
    expect(h.migration.status).toBe("verified");
    process.env.STORAGE_OFFLOAD_ENABLED = "true";
    process.env.JEV_SUPABASE_URL = "https://example.supabase.co";
    process.env.JEV_SUPABASE_SECRET_KEY = "secret";
    resetStorageState();
    const h2 = await health();
    expect(h2.entities.requestDetails.backend).toBe("sqlite");
    expect(h2.entities.requestDetails.tier).toBe("sqlite_local");
    expect(h2.entities.comboTraces.backend).toBe("supabase");
    expect(h2.entities.comboTraces.tier).toBe("postgres_tier1");
    expect(h2.heavyTables.mcpCalls).toBe("supabase");
  });
});
