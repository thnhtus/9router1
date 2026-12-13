// MCP call counters (src/lib/db/repos/mcpCallRepo.js): two recorders share the
// table, writes add up instead of overwriting, and the 24h read merges backends.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";

let tempDir;
const originalDataDir = process.env.DATA_DIR;
const savedEnv = {};

const hourOf = (ms = Date.now()) => new Date(Math.floor(ms / 3600000) * 3600000).toISOString();

beforeEach(() => {
  tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "9router-mcpcalls-"));
  process.env.DATA_DIR = tempDir;
  delete global._dbAdapter;
  vi.resetModules();
  for (const k of ["DATABASE_URL", "JEV_SUPABASE_URL", "JEV_SUPABASE_SECRET_KEY", "MEMORY_SUPABASE_URL", "MEMORY_SUPABASE_SECRET_KEY"]) {
    savedEnv[k] = process.env[k];
    delete process.env[k];
  }
});

afterEach(() => {
  try { global._dbAdapter?.instance?.close?.(); } catch {}
  delete global._dbAdapter;
  if (tempDir) fs.rmSync(tempDir, { recursive: true, force: true });
  if (originalDataDir === undefined) delete process.env.DATA_DIR;
  else process.env.DATA_DIR = originalDataDir;
  for (const [k, v] of Object.entries(savedEnv)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
});

async function settle(times = 25) {
  // bumpMcpCalls is fire-and-forget: let the adapter promise chain run.
  for (let i = 0; i < times; i++) await new Promise((r) => setImmediate(r));
}

describe("mcpCallRepo", () => {
  it("adds up repeated writes instead of overwriting the hour bucket", async () => {
    const { bumpMcpCalls, mcpCallsByServer } = await import("../../src/lib/db/repos/mcpCallRepo.js");
    for (let i = 0; i < 3; i++) bumpMcpCalls(new Map([["memory\nsearch_memory", 1]]));
    await settle();
    expect(await mcpCallsByServer(24)).toEqual({ memory: 3 });
  });

  it("keeps hub and proxy recorders in separate buckets (no double count)", async () => {
    const { bumpMcpCalls, mcpCallsByServer, SOURCE_PROXY } = await import("../../src/lib/db/repos/mcpCallRepo.js");
    bumpMcpCalls(new Map([["9router-hub\nexa__search", 1]]));
    bumpMcpCalls(new Map([["9router-hub\nexa__search", 1]]), { source: SOURCE_PROXY });
    await settle();
    // The dashboard reads the Hub recorder only…
    expect(await mcpCallsByServer(24)).toEqual({ "9router-hub": 1 });
    // …while the model-output estimate is still queryable on its own.
    expect(await mcpCallsByServer(24, { source: SOURCE_PROXY })).toEqual({ "9router-hub": 1 });
    expect(await mcpCallsByServer(24, { source: null })).toEqual({ "9router-hub": 2 });
  });

  it("ignores empty call maps", async () => {
    const { bumpMcpCalls, mcpCallsByServer } = await import("../../src/lib/db/repos/mcpCallRepo.js");
    bumpMcpCalls(new Map());
    await settle();
    expect(await mcpCallsByServer(24)).toEqual({});
  });

  it("excludes buckets older than the 24h window", async () => {
    const { mcpCallsByServer } = await import("../../src/lib/db/repos/mcpCallRepo.js");
    const { getAdapter } = await import("../../src/lib/db/driver.js");
    const db = await getAdapter();
    db.run(
      `INSERT INTO mcpCallHourly(hour, server, tool, source, calls) VALUES(?,?,?,?,?)`,
      [hourOf(Date.now() - 30 * 3600000), "vercel", "", "hub", 9],
    );
    db.run(
      `INSERT INTO mcpCallHourly(hour, server, tool, source, calls) VALUES(?,?,?,?,?)`,
      [hourOf(), "vercel", "", "hub", 2],
    );
    expect(await mcpCallsByServer(24)).toEqual({ vercel: 2 });
  });

  it("merges Supabase rows with SQLite without double counting the same bucket", async () => {
    const { mcpCallsByServer } = await import("../../src/lib/db/repos/mcpCallRepo.js");
    const { getAdapter } = await import("../../src/lib/db/driver.js");
    const db = await getAdapter();
    const hour = hourOf();
    db.run(
      `INSERT INTO mcpCallHourly(hour, server, tool, source, calls) VALUES(?,?,?,?,?)`,
      [hour, "clickup", "list_tasks", "hub", 4],
    );

    // Supabase enabled + stub GET: same hour/server (older backend copy, lower
    // count) plus an hour that only exists there (written before a backend switch).
    process.env.JEV_SUPABASE_URL = "https://x.supabase.co";
    process.env.JEV_SUPABASE_SECRET_KEY = "sk";
    const older = hourOf(Date.now() - 2 * 3600000);
    const fetchMock = vi.fn(async () => new Response(JSON.stringify([
      { hour, server: "clickup", calls: 3 },
      { hour: older, server: "clickup", calls: 5 },
    ]), { status: 200, headers: { "Content-Type": "application/json" } }));
    vi.stubGlobal("fetch", fetchMock);
    try {
      expect(await mcpCallsByServer(24)).toEqual({ clickup: 4 + 5 });
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("increments through the RPC on Supabase instead of overwriting", async () => {
    const { bumpMcpCalls } = await import("../../src/lib/db/repos/mcpCallRepo.js");
    process.env.JEV_SUPABASE_URL = "https://x.supabase.co";
    process.env.JEV_SUPABASE_SECRET_KEY = "sk";
    const bodies = [];
    const fetchMock = vi.fn(async (url, init) => {
      bodies.push({ url: String(url), body: init?.body });
      return new Response("", { status: 204 });
    });
    vi.stubGlobal("fetch", fetchMock);
    try {
      bumpMcpCalls(new Map([["postman\ncollections", 2]]), { source: "proxy" });
      await settle();
      expect(bodies).toHaveLength(1);
      expect(bodies[0].url).toContain("/rest/v1/rpc/mcp_call_hourly_inc");
      expect(JSON.parse(bodies[0].body)).toMatchObject({ p_server: "postman", p_tool: "collections", p_source: "proxy", p_calls: 2 });
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe("migration 014 (mcpCallHourly source)", () => {
  it("rebuilds the old table keeping every row under source=hub", async () => {
    const Database = (await import("better-sqlite3")).default;
    const db = new Database(":memory:");
    db.exec(`
      CREATE TABLE mcpCallHourly (
        hour TEXT NOT NULL, server TEXT NOT NULL, tool TEXT NOT NULL DEFAULT '',
        calls INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY (hour, server, tool)
      );
      INSERT INTO mcpCallHourly VALUES ('2026-12-12T10:00:00.000Z', 'memory', 'search_memory', 7);
      INSERT INTO mcpCallHourly VALUES ('2026-12-12T10:00:00.000Z', 'clickup', '', 2);
    `);
    const shim = { all: (sql) => db.prepare(sql).all(), exec: (sql) => db.exec(sql) };
    const { default: migration } = await import("../../src/lib/db/migrations/014-mcp-call-hourly-source.js");
    migration.up(shim);

    const cols = db.prepare("PRAGMA table_info(mcpCallHourly)").all();
    expect(cols.map((c) => c.name)).toEqual(["hour", "server", "tool", "source", "calls"]);
    expect(cols.filter((c) => c.pk > 0).map((c) => c.name)).toEqual(["hour", "server", "tool", "source"]);
    expect(db.prepare("SELECT server, tool, source, calls FROM mcpCallHourly ORDER BY server").all()).toEqual([
      { server: "clickup", tool: "", source: "hub", calls: 2 },
      { server: "memory", tool: "search_memory", source: "hub", calls: 7 },
    ]);
    // Same bucket now holds one row per recorder.
    db.exec(`INSERT INTO mcpCallHourly VALUES ('2026-12-12T10:00:00.000Z', 'memory', 'search_memory', 'proxy', 1)`);
    expect(db.prepare("SELECT count(*) AS n FROM mcpCallHourly").get().n).toBe(3);
    db.close();
  });

  it("is a no-op when the table was already migrated (or does not exist yet)", async () => {
    const Database = (await import("better-sqlite3")).default;
    const db = new Database(":memory:");
    const shim = { all: (sql) => db.prepare(sql).all(), exec: (sql) => db.exec(sql) };
    const { default: migration } = await import("../../src/lib/db/migrations/014-mcp-call-hourly-source.js");
    migration.up(shim); // no table at all
    db.exec(`CREATE TABLE mcpCallHourly (hour TEXT, server TEXT, tool TEXT DEFAULT '', source TEXT DEFAULT 'hub', calls INTEGER DEFAULT 0, PRIMARY KEY (hour, server, tool, source))`);
    migration.up(shim); // already has source
    expect(db.prepare("PRAGMA table_info(mcpCallHourly)").all().map((c) => c.name)).toContain("source");
    db.close();
  });
});
