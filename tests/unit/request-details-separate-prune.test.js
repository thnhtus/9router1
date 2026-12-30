import { describe, it, expect, vi, beforeEach } from "vitest";
import { DatabaseSync } from "node:sqlite";

const mocks = vi.hoisted(() => ({
  pgQuery: vi.fn(),
  supaGetAll: vi.fn(),
  supaDelete: vi.fn(),
}));

vi.mock("@/lib/db/postgres.js", () => ({
  isPostgresEnabled: () => false,
  pgQuery: mocks.pgQuery,
}));

vi.mock("@/lib/db/storage/remote.js", () => ({
  supaDelete: mocks.supaDelete,
  supaGet: vi.fn(),
  supaGetAll: mocks.supaGetAll,
  supaGetWithCount: vi.fn(),
  supaUpsert: vi.fn(),
}));

import { __test__ } from "@/lib/db/repos/requestDetailsRepo.js";

function createTestDbAdapter() {
  const raw = new DatabaseSync(":memory:");
  raw.exec(`
    CREATE TABLE requestDetails (
      id TEXT PRIMARY KEY,
      timestamp TEXT NOT NULL,
      provider TEXT,
      model TEXT,
      connectionId TEXT,
      status TEXT,
      data TEXT NOT NULL
    );
  `);
  return {
    raw,
    transaction(fn) {
      raw.exec("BEGIN");
      try {
        fn();
        raw.exec("COMMIT");
      } catch (err) {
        raw.exec("ROLLBACK");
        throw err;
      }
    },
    run(sql, params = []) {
      return raw.prepare(sql).run(...params);
    },
    get(sql, params = []) {
      return raw.prepare(sql).get(...params);
    },
    all(sql, params = []) {
      return raw.prepare(sql).all(...params);
    },
  };
}

function makeItem(id, provider, offsetSec) {
  return {
    id,
    provider,
    model: "test-model",
    timestamp: new Date(Date.UTC(2026, 11, 30, 0, 0, offsetSec)).toISOString(),
    status: "ok",
  };
}

describe("requestDetailsRepo separate prune quotas (spec 055)", () => {
  beforeEach(() => {
    mocks.pgQuery.mockReset();
    mocks.supaGetAll.mockReset();
    mocks.supaDelete.mockReset();
  });

  it("parsePositiveInt falls back for invalid/zero/negative values", () => {
    expect(__test__.parsePositiveInt("50", 200)).toBe(50);
    expect(__test__.parsePositiveInt(0, 1000)).toBe(1000);
    expect(__test__.parsePositiveInt(-5, 1000)).toBe(1000);
    expect(__test__.parsePositiveInt("abc", 1000)).toBe(1000);
    expect(__test__.parsePositiveInt(undefined, 1000)).toBe(1000);
  });

  it("SQLite: regular traffic never evicts harness:* rows and NULL provider is pruned as regular", () => {
    const db = createTestDbAdapter();
    const items = [
      ...Array.from({ length: 5 }, (_, i) => makeItem(`h-${i}`, "harness:claude", i)),
      ...Array.from({ length: 4 }, (_, i) => makeItem(`n-${i}`, null, 10 + i)),
      ...Array.from({ length: 6 }, (_, i) => makeItem(`r-${i}`, "openai", 20 + i)),
    ];

    __test__.writeBatch(db, items, { maxRecords: 4, harnessMaxRecords: 10, maxJsonSize: 4096 * 1024 });

    const harnessRows = db.all("SELECT id FROM requestDetails WHERE provider LIKE 'harness:%' ORDER BY timestamp ASC");
    const regularRows = db.all("SELECT id FROM requestDetails WHERE provider IS NULL OR provider NOT LIKE 'harness:%' ORDER BY timestamp ASC");

    expect(harnessRows.map((r) => r.id)).toEqual(["h-0", "h-1", "h-2", "h-3", "h-4"]);
    expect(regularRows.map((r) => r.id)).toEqual(["r-2", "r-3", "r-4", "r-5"]);
  });

  it("SQLite: harness:* rows obey their own cap without affecting regular rows", () => {
    const db = createTestDbAdapter();
    const items = [
      ...Array.from({ length: 6 }, (_, i) => makeItem(`h-${i}`, "harness:pi", i)),
      ...Array.from({ length: 3 }, (_, i) => makeItem(`r-${i}`, "anthropic", 10 + i)),
    ];

    __test__.writeBatch(db, items, { maxRecords: 10, harnessMaxRecords: 2, maxJsonSize: 4096 * 1024 });

    const harnessRows = db.all("SELECT id FROM requestDetails WHERE provider LIKE 'harness:%' ORDER BY timestamp ASC");
    const regularRows = db.all("SELECT id FROM requestDetails WHERE provider IS NULL OR provider NOT LIKE 'harness:%' ORDER BY timestamp ASC");

    expect(harnessRows.map((r) => r.id)).toEqual(["h-4", "h-5"]);
    expect(regularRows.map((r) => r.id)).toEqual(["r-0", "r-1", "r-2"]);
  });

  it("Postgres: counts and deletes harness:* and regular/NULL groups separately", async () => {
    mocks.pgQuery.mockImplementation(async (sql) => {
      if (sql.includes("INSERT INTO")) return { rowCount: 1 };
      if (sql.includes("COUNT(*)") && sql.includes("NOT LIKE 'harness:%'")) return { rows: [{ c: 8 }] };
      if (sql.includes("COUNT(*)") && sql.includes("LIKE 'harness:%'")) return { rows: [{ c: 5 }] };
      return { rowCount: 1 };
    });

    await __test__.writeBatchPg([makeItem("r-1", "openai", 1)], {
      maxRecords: 3,
      harnessMaxRecords: 2,
      maxJsonSize: 4096 * 1024,
    });

    const deleteCalls = mocks.pgQuery.mock.calls.filter(([sql]) => sql.includes("DELETE FROM"));
    expect(deleteCalls).toHaveLength(2);
    expect(deleteCalls[0][0]).toContain("WHERE provider LIKE 'harness:%'");
    expect(deleteCalls[0][1]).toEqual([3]); // 5 - 2
    expect(deleteCalls[1][0]).toContain("WHERE provider IS NULL OR provider NOT LIKE 'harness:%'");
    expect(deleteCalls[1][1]).toEqual([5]); // 8 - 3
  });

  it("Supabase: partitions harness:* vs regular/NULL using supaGetAll with scaled maxRows", async () => {
    mocks.supaGetAll.mockResolvedValueOnce([
      { id: "h1", provider: "harness:a" },
      { id: "h2", provider: "harness:a" },
      { id: "h3", provider: "harness:a" },
      { id: "n1", provider: null },
      { id: "r1", provider: "openai" },
      { id: "r2", provider: "openai" },
    ]);
    mocks.supaDelete.mockResolvedValue(true);

    await __test__.pruneRequestDetailsSupa(1, 2);

    expect(mocks.supaGetAll).toHaveBeenCalledWith(
      "requestDetails",
      "select=id,provider&order=timestamp.asc",
      expect.objectContaining({ pageSize: 1000, maxRows: 5000 })
    );
    expect(mocks.supaDelete).toHaveBeenCalledTimes(1);
    expect(mocks.supaDelete).toHaveBeenCalledWith("requestDetails", "id=in.(h1,n1,r1)");
  });

  it("Supabase: scales maxRows above 5000 when configured limits are large", async () => {
    mocks.supaGetAll.mockResolvedValueOnce([]);
    await __test__.pruneRequestDetailsSupa(1000, 5000);
    expect(mocks.supaGetAll).toHaveBeenCalledWith(
      "requestDetails",
      "select=id,provider&order=timestamp.asc",
      expect.objectContaining({ maxRows: 6500 })
    );
  });
});
