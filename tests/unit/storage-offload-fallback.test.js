import { describe, it, expect, beforeEach } from "vitest";
import { ObservabilityQueue } from "../../src/lib/db/storage/observabilityQueue.js";
import { markBackendError, resolveBackend, resetStorageState } from "../../src/lib/db/storage/resolver.js";

beforeEach(() => { resetStorageState(); delete process.env.JEV_SUPABASE_URL; delete process.env.JEV_SUPABASE_SECRET_KEY; });

describe("tiered fail-open fallback", () => {
  it("bounded queue drops oldest when full and drains in order", async () => {
    const q = new ObservabilityQueue({ capacity: 2, retryMs: 60000, autoDrain: false });
    const sent = [];
    q.enqueue(1, async (v) => { sent.push(v); });
    q.enqueue(2, async (v) => { sent.push(v); });
    q.enqueue(3, async (v) => { sent.push(v); });
    expect(q.depth).toBe(2);
    expect(sent).toEqual([]);
    await q.drain();
    expect(sent).toEqual([2, 3]);
    expect(q.depth).toBe(0);
  });
  it("queue keeps failed item for retry without throwing", async () => {
    const q = new ObservabilityQueue({ capacity: 3, retryMs: 60000, autoDrain: false });
    let attempts = 0;
    q.enqueue({ ok: true }, async () => { attempts++; if (attempts === 1) throw new Error("down"); });
    expect(await q.drain()).toBe(0);
    expect(q.depth).toBe(1);
    expect(await q.drain()).toBe(1);
    expect(q.depth).toBe(0);
  });
  it("configuration error caches backoff so resolveBackend falls back", () => {
    process.env.STORAGE_OFFLOAD_ENABLED = "true";
    process.env.JEV_SUPABASE_URL = "https://example.supabase.co";
    process.env.JEV_SUPABASE_SECRET_KEY = "secret";
    markBackendError("tokenSaverHourly", "supabase", Object.assign(new Error("HTTP 404 not found"), { status: 404 }));
    expect(resolveBackend("tokenSaverHourly")).toBe("sqlite");
  });
  it("connection/DNS error backs off dead postgres so resolver falls back to supabase REST", () => {
    process.env.STORAGE_OFFLOAD_ENABLED = "true";
    process.env.DATABASE_URL = "postgres://dead-host/db";
    process.env.JEV_SUPABASE_URL = "https://example.supabase.co";
    process.env.JEV_SUPABASE_SECRET_KEY = "secret";
    markBackendError("tokenSaverHourly", "postgres", Object.assign(new Error("getaddrinfo ENOTFOUND db.example.supabase.co"), { code: "ENOTFOUND" }));
    expect(resolveBackend("tokenSaverHourly")).toBe("supabase");
    delete process.env.DATABASE_URL;
  });
});
