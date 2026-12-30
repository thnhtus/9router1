import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { d1Enabled, d1Query } from "@/lib/db/d1Rest.js";
import { d1UpsertRow } from "@/lib/db/storage/d1Remote.js";
import {
  resolveBackend,
  resetStorageState,
  getResolverHealth,
  isBackendBackedOff,
} from "@/lib/db/storage/resolver.js";
import { backendFor } from "@/lib/db/storageBackend.js";

const ENV_KEYS = [
  "DATABASE_URL",
  "JEV_SUPABASE_URL",
  "JEV_SUPABASE_SECRET_KEY",
  "MEMORY_SUPABASE_URL",
  "MEMORY_SUPABASE_SECRET_KEY",
  "CLOUDFLARE_ACCOUNT_ID",
  "CLOUDFLARE_D1_DATABASE_ID",
  "CLOUDFLARE_API_TOKEN",
  "D1_OFFLOAD_ENABLED",
  "STORAGE_OFFLOAD_ENABLED",
  "STORAGE_OFFLOAD_HEAVY",
];

describe("D1 optional Tier 1 offload backend", () => {
  const savedEnv = {};

  beforeEach(() => {
    resetStorageState();
    for (const k of ENV_KEYS) {
      savedEnv[k] = process.env[k];
      delete process.env[k];
    }
    vi.restoreAllMocks();
  });

  afterEach(() => {
    for (const k of ENV_KEYS) {
      if (savedEnv[k] === undefined) delete process.env[k];
      else process.env[k] = savedEnv[k];
    }
  });

  it("reports d1Disabled when env vars are missing and falls back to sqlite", () => {
    expect(d1Enabled()).toBe(false);
    expect(resolveBackend("usageDaily")).toBe("sqlite");
    expect(getResolverHealth().d1.enabled).toBe(false);
  });

  it("keeps sqlite unless D1_OFFLOAD_ENABLED=true even when CLOUDFLARE_* env vars are set", () => {
    process.env.CLOUDFLARE_ACCOUNT_ID = "acc123";
    process.env.CLOUDFLARE_D1_DATABASE_ID = "db456";
    process.env.CLOUDFLARE_API_TOKEN = "tok789";

    expect(d1Enabled()).toBe(true);
    expect(resolveBackend("usageDaily")).toBe("sqlite");
  });

  it("resolves Tier 1 entities to d1 when opted in and Postgres/Supabase are absent", () => {
    process.env.D1_OFFLOAD_ENABLED = "true";
    process.env.CLOUDFLARE_ACCOUNT_ID = "acc123";
    process.env.CLOUDFLARE_D1_DATABASE_ID = "db456";
    process.env.CLOUDFLARE_API_TOKEN = "tok789";

    expect(d1Enabled()).toBe(true);
    expect(resolveBackend("usageDaily")).toBe("d1");
    expect(resolveBackend("jevHourly")).toBe("d1");
    expect(backendFor("settings")).toBe("sqlite");
    expect(backendFor("providers")).toBe("sqlite");
    expect(resolveBackend("requestDetails")).toBe("sqlite");
    expect(resolveBackend("modelAgentRuns")).toBe("sqlite");
    expect(resolveBackend("jevLogs")).toBe("sqlite");
    expect(getResolverHealth().d1.enabled).toBe(true);
  });

  it("prefers postgres > supabase > d1 > sqlite", () => {
    process.env.D1_OFFLOAD_ENABLED = "true";
    process.env.CLOUDFLARE_ACCOUNT_ID = "acc123";
    process.env.CLOUDFLARE_D1_DATABASE_ID = "db456";
    process.env.CLOUDFLARE_API_TOKEN = "tok789";
    expect(resolveBackend("usageDaily")).toBe("d1");

    process.env.JEV_SUPABASE_URL = "https://example.supabase.co";
    process.env.JEV_SUPABASE_SECRET_KEY = "sb-secret";
    expect(resolveBackend("usageDaily")).toBe("supabase");

    process.env.DATABASE_URL = "postgres://user:pass@localhost:5432/db";
    expect(resolveBackend("usageDaily")).toBe("postgres");
  });

  it("sends parameterized SQL to Cloudflare D1 REST API and backs off on HTTP 429", async () => {
    process.env.D1_OFFLOAD_ENABLED = "true";
    process.env.CLOUDFLARE_ACCOUNT_ID = "acc123";
    process.env.CLOUDFLARE_D1_DATABASE_ID = "db456";
    process.env.CLOUDFLARE_API_TOKEN = "tok789";

    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce({
      ok: true,
      json: async () => ({ success: true, result: [{ results: [], success: true, meta: { changes: 1 } }] }),
    });

    await d1UpsertRow("usageDaily", { dateKey: "2026-12-30", requests: 5 }, ["date_key"]);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    const [url, init] = fetchSpy.mock.calls[0];
    expect(url).toContain("/accounts/acc123/d1/database/db456/query");
    const body = JSON.parse(init.body);
    expect(body.sql).toContain("INSERT INTO usage_daily");
    expect(body.sql).toContain("ON CONFLICT(date_key)");
    expect(body.params).toEqual(["2026-12-30", 5]);

    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce({
      ok: false,
      status: 429,
      text: async () => "rate limited",
    });

    await expect(d1UpsertRow("usageDaily", { dateKey: "2026-12-30", requests: 6 }, ["date_key"])).rejects.toThrow(
      /429/
    );
    expect(isBackendBackedOff("usageDaily", "d1")).toBe(true);
    expect(resolveBackend("usageDaily")).toBe("sqlite");
  });

  it("returns null from d1Query when not configured", async () => {
    expect(await d1Query("SELECT 1")).toBeNull();
  });
});
