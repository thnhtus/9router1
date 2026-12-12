import { describe, it, expect, beforeEach, afterEach } from "vitest";

describe("supabaseRest (env-gated)", () => {
  const saved = {};
  beforeEach(() => {
    saved.url = process.env.JEV_SUPABASE_URL;
    saved.key = process.env.JEV_SUPABASE_SECRET_KEY;
    saved.murl = process.env.MEMORY_SUPABASE_URL;
    saved.mkey = process.env.MEMORY_SUPABASE_SECRET_KEY;
    delete process.env.JEV_SUPABASE_URL;
    delete process.env.JEV_SUPABASE_SECRET_KEY;
    delete process.env.MEMORY_SUPABASE_URL;
    delete process.env.MEMORY_SUPABASE_SECRET_KEY;
  });
  afterEach(() => {
    if (saved.url !== undefined) process.env.JEV_SUPABASE_URL = saved.url;
    if (saved.key !== undefined) process.env.JEV_SUPABASE_SECRET_KEY = saved.key;
    if (saved.murl !== undefined) process.env.MEMORY_SUPABASE_URL = saved.murl;
    if (saved.mkey !== undefined) process.env.MEMORY_SUPABASE_SECRET_KEY = saved.mkey;
  });

  it("disabled when env missing", async () => {
    const m = await import("../../src/lib/db/supabaseRest.js");
    expect(m.supabaseEnabled()).toBe(false);
  });

  it("supabaseGet returns null when disabled", async () => {
    const m = await import("../../src/lib/db/supabaseRest.js");
    const r = await m.supabaseGet("any_table", "select=*");
    expect(r).toBeNull();
  });

  it("supabaseInsert returns null when disabled", async () => {
    const m = await import("../../src/lib/db/supabaseRest.js");
    const r = await m.supabaseInsert("any_table", [{ a: 1 }]);
    expect(r).toBeNull();
  });

  it("enabled when env set", async () => {
    process.env.JEV_SUPABASE_URL = "https://x.supabase.co";
    process.env.JEV_SUPABASE_SECRET_KEY = "sk";
    const m = await import("../../src/lib/db/supabaseRest.js");
    expect(m.supabaseEnabled()).toBe(true);
    expect(m.baseUrl()).toBe("https://x.supabase.co");
  });
});
