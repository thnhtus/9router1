import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { ENTITIES, TIER, entityConfig, FALLBACK } from "../../src/lib/db/storage/entities.js";
import { camelToSnake, snakeToCamel, toSnakeRow, fromSnakeRow } from "../../src/lib/db/storage/mapping.js";
import { resolveBackend, resetStorageState, isOffloadEnabled } from "../../src/lib/db/storage/resolver.js";

const saved = { ...process.env };
beforeEach(() => {
  resetStorageState();
  delete process.env.DATABASE_URL;
  delete process.env.JEV_SUPABASE_URL;
  delete process.env.JEV_SUPABASE_SECRET_KEY;
  delete process.env.STORAGE_OFFLOAD_ENABLED;
  delete process.env.STORAGE_OFFLOAD_HEAVY;
  delete process.env.STORAGE_OFFLOAD_REQUEST_DETAILS;
});
afterEach(() => { process.env = { ...saved }; resetStorageState(); });

describe("storage offload resolver/mapping", () => {
  it("registry carries canonical names, fallback classes, and tiering", () => {
    expect(entityConfig("requestDetails")).toMatchObject({ supabase: "request_details", fallback: FALLBACK.QUEUE, tier: TIER.SQLITE_LOCAL });
    expect(entityConfig("modelAgentRuns").tier).toBe(TIER.SQLITE_LOCAL);
    expect(entityConfig("usageHistory")).toMatchObject({ fallback: FALLBACK.DURABLE, tier: TIER.SQLITE_LOCAL });
    expect(entityConfig("jevLogs").tier).toBe(TIER.SQLITE_LOCAL);
    expect(entityConfig("usageDaily").tier).toBe(TIER.POSTGRES_TIER1);
    expect(entityConfig("comboTraces").tier).toBe(TIER.POSTGRES_TIER1);
    expect(Object.keys(ENTITIES).length).toBeGreaterThan(10);
  });
  it("maps camelCase and snake_case keys", () => {
    expect(camelToSnake("ownerType")).toBe("owner_type");
    expect(snakeToCamel("started_at")).toBe("startedAt");
    expect(toSnakeRow({ connectionId: "x", tokensTotal: 2 })).toEqual({ connection_id: "x", tokens_total: 2 });
    expect(fromSnakeRow({ workflow_id: "w" })).toEqual({ workflowId: "w" });
  });
  it("keeps heavy entities on SQLite by default and routes Tier 1 to remote", () => {
    expect(resolveBackend("comboTraces")).toBe("sqlite");
    process.env.STORAGE_OFFLOAD_ENABLED = "true";
    process.env.JEV_SUPABASE_URL = "https://example.supabase.co";
    process.env.JEV_SUPABASE_SECRET_KEY = "secret";
    // Heavy entities stay on local SQLite unless explicitly opted in.
    expect(resolveBackend("requestDetails")).toBe("sqlite");
    expect(resolveBackend("modelAgentRuns")).toBe("sqlite");
    expect(resolveBackend("usageHistory")).toBe("sqlite");
    expect(resolveBackend("jevLogs")).toBe("sqlite");
    // Tier 1 entities route to Supabase / Postgres.
    expect(resolveBackend("comboTraces")).toBe("supabase");
    expect(resolveBackend("usageDaily")).toBe("supabase");
    process.env.DATABASE_URL = "postgres://local";
    expect(resolveBackend("tokenSaverHourly")).toBe("postgres");
    // Opt-in unlocks heavy offload (e.g. Supabase Pro).
    process.env.STORAGE_OFFLOAD_HEAVY = "true";
    expect(resolveBackend("requestDetails")).toBe("postgres");
    // Global rollback switch still forces SQLite everywhere.
    process.env.STORAGE_OFFLOAD_ENABLED = "false";
    expect(isOffloadEnabled()).toBe(false);
    expect(resolveBackend("tokenSaverHourly")).toBe("sqlite");
    expect(resolveBackend("requestDetails")).toBe("sqlite");
  });
});
