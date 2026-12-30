import { describe, it, expect, beforeEach, vi } from "vitest";
import {
  getMachineData,
  saveMachineData,
  updateMachineProvider,
  deleteMachineData,
  __getCacheStats,
  __clearCache,
} from "../../cloud/src/services/storage.js";
import { handleCleanup } from "../../cloud/src/handlers/cleanup.js";

function createMockD1() {
  const machines = new Map();
  const machineProviders = new Map(); // key: `${machineId}::${connectionId}`
  const usageHourly = new Map();
  const queryLog = [];

  function pk(machineId, connectionId) {
    return `${machineId}::${connectionId}`;
  }

  function makeStmt(sql) {
    let bound = [];
    const stmt = {
      sql,
      bind(...params) {
        bound = params;
        return stmt;
      },
      async first() {
        queryLog.push({ op: "first", sql, bound });
        if (/SELECT data FROM machines WHERE machineId = \?/i.test(sql)) {
          return machines.get(bound[0]) || null;
        }
        if (/SELECT data FROM machine_providers WHERE machineId = \? AND connectionId = \?/i.test(sql)) {
          return machineProviders.get(pk(bound[0], bound[1])) || null;
        }
        return null;
      },
      async all() {
        queryLog.push({ op: "all", sql, bound });
        if (/SELECT connectionId, data FROM machine_providers WHERE machineId = \?/i.test(sql)) {
          const results = [];
          for (const row of machineProviders.values()) {
            if (row.machineId === bound[0]) results.push({ connectionId: row.connectionId, data: row.data });
          }
          return { results };
        }
        return { results: [] };
      },
      async run() {
        queryLog.push({ op: "run", sql, bound });
        if (/INSERT INTO machines/i.test(sql)) {
          machines.set(bound[0], { machineId: bound[0], data: bound[1], updatedAt: bound[2] });
          return { meta: { changes: 1 } };
        }
        if (/INSERT INTO machine_providers/i.test(sql)) {
          machineProviders.set(pk(bound[0], bound[1]), {
            machineId: bound[0],
            connectionId: bound[1],
            data: bound[2],
            updatedAt: bound[3],
          });
          return { meta: { changes: 1 } };
        }
        if (/DELETE FROM machine_providers WHERE machineId = \?/i.test(sql)) {
          let changes = 0;
          for (const [k, row] of machineProviders) {
            if (row.machineId === bound[0]) {
              machineProviders.delete(k);
              changes++;
            }
          }
          return { meta: { changes } };
        }
        if (/DELETE FROM machine_providers/i.test(sql) && /updatedAt < \?/i.test(sql)) {
          const cutoff = bound[0];
          let changes = 0;
          for (const [k, row] of machineProviders) {
            const parent = machines.get(row.machineId);
            if (row.updatedAt < cutoff || !parent) {
              machineProviders.delete(k);
              changes++;
            }
          }
          return { meta: { changes } };
        }
        if (/DELETE FROM machines WHERE machineId = \?/i.test(sql)) {
          const existed = machines.delete(bound[0]);
          return { meta: { changes: existed ? 1 : 0 } };
        }
        if (/DELETE FROM machines/i.test(sql) && /updatedAt < \?/i.test(sql)) {
          const cutoff = bound[0];
          let changes = 0;
          for (const [k, row] of machines) {
            const hasActiveProvider = [...machineProviders.values()].some((p) => p.machineId === row.machineId);
            if (row.updatedAt < cutoff && !hasActiveProvider) {
              machines.delete(k);
              changes++;
            }
          }
          return { meta: { changes } };
        }
        if (/DELETE FROM usage_hourly WHERE bucketHour < \?/i.test(sql)) {
          const cutoff = bound[0];
          let changes = 0;
          for (const [k, row] of usageHourly) {
            if (row.bucketHour < cutoff) {
              usageHourly.delete(k);
              changes++;
            }
          }
          return { meta: { changes } };
        }
        return { meta: { changes: 0 } };
      },
    };
    return stmt;
  }

  return {
    DB: {
      prepare: (sql) => makeStmt(sql),
      async batch(stmts) {
        const out = [];
        for (const s of stmts) out.push(await s.run());
        return out;
      },
    },
    _machines: machines,
    _providers: machineProviders,
    _usage: usageHourly,
    _queryLog: queryLog,
  };
}

describe("cloud/src/services/storage.js (D1 optimization)", () => {
  beforeEach(() => {
    __clearCache();
    vi.useRealTimers();
  });

  it("saves metadata in machines and providers in machine_providers without duplicating providers blob", async () => {
    const mock = createMockD1();
    await saveMachineData(
      "m1",
      {
        providers: {
          p1: { id: "p1", provider: "openai", accessToken: "t1" },
          p2: { id: "p2", provider: "anthropic", accessToken: "t2" },
        },
        combos: [{ name: "fast" }],
        apiKeys: [{ key: "sk-1" }],
        modelAliases: { gpt: "gpt-4o" },
      },
      mock
    );

    const savedMeta = JSON.parse(mock._machines.get("m1").data);
    expect(savedMeta.providers).toBeUndefined();
    expect(savedMeta.combos).toEqual([{ name: "fast" }]);
    expect(mock._providers.size).toBe(2);
    expect(JSON.parse(mock._providers.get("m1::p1").data).accessToken).toBe("t1");
  });

  it("updates two providers concurrently without lost updates or rewriting machines.data", async () => {
    const mock = createMockD1();
    await saveMachineData(
      "m1",
      {
        providers: {
          p1: { id: "p1", provider: "openai", accessToken: "old-1", status: "active" },
          p2: { id: "p2", provider: "anthropic", accessToken: "old-2", status: "active" },
        },
        apiKeys: [{ key: "sk-1" }],
      },
      mock
    );
    mock._queryLog.length = 0;

    await Promise.all([
      updateMachineProvider("m1", "p1", { accessToken: "new-1" }, mock),
      updateMachineProvider("m1", "p2", { status: "unavailable", lastError: "429" }, mock),
    ]);

    expect(mock._queryLog.some((q) => q.op === "run" && /INSERT INTO machines/i.test(q.sql))).toBe(false);

    __clearCache();
    const merged = await getMachineData("m1", mock);
    expect(merged.providers.p1.accessToken).toBe("new-1");
    expect(merged.providers.p2.status).toBe("unavailable");
    expect(merged.providers.p2.lastError).toBe("429");
  });

  it("dual-reads legacy providers still stored inside machines.data", async () => {
    const mock = createMockD1();
    mock._machines.set("legacy-m", {
      machineId: "legacy-m",
      updatedAt: new Date().toISOString(),
      data: JSON.stringify({
        apiKeys: [{ key: "sk-leg" }],
        providers: {
          p1: { id: "p1", provider: "openai", accessToken: "legacy-token" },
        },
      }),
    });

    const data = await getMachineData("legacy-m", mock);
    expect(data.providers.p1.accessToken).toBe("legacy-token");

    // Atomic update on legacy provider writes to normalized table
    await updateMachineProvider("legacy-m", "p1", { accessToken: "migrated-token" }, mock);
    expect(mock._providers.has("legacy-m::p1")).toBe(true);

    __clearCache();
    const after = await getMachineData("legacy-m", mock);
    expect(after.providers.p1.accessToken).toBe("migrated-token");
  });

  it("deletes both machine and provider rows on deleteMachineData and handleCleanup", async () => {
    const mock = createMockD1();
    const oldTs = new Date(Date.now() - 10 * 24 * 60 * 60 * 1000).toISOString();
    mock._machines.set("old-m", { machineId: "old-m", data: "{}", updatedAt: oldTs });
    mock._providers.set("old-m::p1", { machineId: "old-m", connectionId: "p1", data: "{}", updatedAt: oldTs });
    mock._providers.set("orphan-m::p9", {
      machineId: "orphan-m",
      connectionId: "p9",
      data: "{}",
      updatedAt: new Date().toISOString(),
    });

    const res = await handleCleanup(mock);
    expect(res.success).toBe(true);
    expect(res.deleted).toBe(1);
    expect(res.deletedProviders).toBe(2);
    expect(mock._machines.size).toBe(0);
    expect(mock._providers.size).toBe(0);

    // Active provider with stale parent machines.updatedAt must NOT be deleted
    mock._machines.set("stale-meta-m", { machineId: "stale-meta-m", data: "{}", updatedAt: oldTs });
    mock._providers.set("stale-meta-m::p-fresh", {
      machineId: "stale-meta-m",
      connectionId: "p-fresh",
      data: "{}",
      updatedAt: new Date().toISOString(),
    });
    const res2 = await handleCleanup(mock);
    expect(res2.deleted).toBe(0);
    expect(res2.deletedProviders).toBe(0);
    expect(mock._machines.has("stale-meta-m")).toBe(true);
    expect(mock._providers.has("stale-meta-m::p-fresh")).toBe(true);
    await deleteMachineData("stale-meta-m", mock);

    await saveMachineData("m2", { providers: { p1: { id: "p1" } } }, mock);
    await deleteMachineData("m2", mock);
    expect(mock._machines.size).toBe(0);
    expect(mock._providers.size).toBe(0);
  });

  it("enforces MAX_CACHE_ENTRIES and expires stale cache entries", async () => {
    const env = { ...createMockD1(), MAX_CACHE_ENTRIES: 3 };
    await saveMachineData("m1", { providers: {} }, env);
    await saveMachineData("m2", { providers: {} }, env);
    await saveMachineData("m3", { providers: {} }, env);
    await saveMachineData("m4", { providers: {} }, env);

    expect(__getCacheStats().size).toBe(3);

    vi.useFakeTimers();
    await saveMachineData("m5", { providers: {} }, env);
    vi.advanceTimersByTime(6000);
    await getMachineData("m5", env); // should miss TTL and re-read D1
    expect(env._queryLog.some((q) => q.op === "first" && q.bound[0] === "m5")).toBe(true);
  });
});
