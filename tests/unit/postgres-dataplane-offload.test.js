import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";

describe("postgres data-plane (lazy/fail-open)", () => {
  const orig = process.env.DATABASE_URL;
  afterEach(() => {
    if (orig === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = orig;
    vi.resetModules();
  });

  it("does not enable when DATABASE_URL is unset", async () => {
    delete process.env.DATABASE_URL;
    const pg = await import("../../src/lib/db/postgres.js");
    expect(pg.isPostgresEnabled()).toBe(false);
    const pool = await pg.getPgPool();
    expect(pool).toBeNull();
  });

  it("pgQuery fails open when DATABASE_URL is unset", async () => {
    delete process.env.DATABASE_URL;
    const pg = await import("../../src/lib/db/postgres.js");
    const res = await pg.pgQuery("SELECT 1");
    expect(res).toBeNull();
  });

  it("reports health shape", async () => {
    delete process.env.DATABASE_URL;
    const pg = await import("../../src/lib/db/postgres.js");
    const h = pg.getPostgresHealth();
    expect(h).toMatchObject({ enabled: false });
    expect(typeof h.initialized).toBe("boolean");
  });
});
