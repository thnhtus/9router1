import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import {
  storageEnabled,
  uploadObject,
  downloadObject,
  headObject,
  listObjects,
  deleteObjects,
} from "../../src/lib/db/storage/supabaseStorage.js";

const origFetch = globalThis.fetch;

beforeEach(() => {
  process.env.JEV_SUPABASE_URL = "https://example.supabase.co";
  process.env.JEV_SUPABASE_SECRET_KEY = "test-secret-key";
});

afterEach(() => {
  globalThis.fetch = origFetch;
  delete process.env.JEV_SUPABASE_URL;
  delete process.env.JEV_SUPABASE_SECRET_KEY;
  vi.restoreAllMocks();
});

describe("supabaseStorage REST client", () => {
  it("reports enabled only when URL and key are configured", () => {
    expect(storageEnabled()).toBe(true);
    delete process.env.JEV_SUPABASE_SECRET_KEY;
    expect(storageEnabled()).toBe(false);
  });

  it("uploads gzip buffer with expected headers and returns metadata", async () => {
    globalThis.fetch = vi.fn(async (url, init) => {
      expect(String(url)).toBe("https://example.supabase.co/storage/v1/object/archives/requestDetails/2026/a.jsonl.gz");
      expect(init.method).toBe("POST");
      expect(init.headers["Content-Type"]).toBe("application/gzip");
      expect(init.headers["x-upsert"]).toBe("true");
      expect(init.headers.Authorization).toBe("Bearer test-secret-key");
      return new Response(JSON.stringify({ Key: "archives/requestDetails/2026/a.jsonl.gz", Id: "obj-1" }), {
        status: 200,
      });
    });

    const buf = Buffer.from("gzip-bytes");
    const res = await uploadObject("archives", "requestDetails/2026/a.jsonl.gz", buf, { upsert: true });
    expect(res.ok).toBe(true);
    expect(res.bytes).toBe(buf.byteLength);
    expect(res.id).toBe("obj-1");
  });

  it("throws informative error on HTTP failure", async () => {
    globalThis.fetch = vi.fn(async () => new Response("bucket full", { status: 413 }));
    await expect(uploadObject("archives", "x.gz", Buffer.from("abc"))).rejects.toThrow(/HTTP 413/);
  });

  it("returns null on 404 for downloadObject and headObject", async () => {
    globalThis.fetch = vi.fn(async () => new Response("not found", { status: 404 }));
    expect(await downloadObject("archives", "missing.gz")).toBeNull();
    expect(await headObject("archives", "missing.gz")).toBeNull();
  });

  it("downloads object bytes and reads HEAD metadata", async () => {
    const payload = Buffer.from("hello-gz");
    globalThis.fetch = vi.fn(async (_url, init) => {
      if (init.method === "HEAD") {
        return new Response(null, {
          status: 200,
          headers: { "content-length": String(payload.byteLength), "content-type": "application/gzip" },
        });
      }
      return new Response(payload, { status: 200 });
    });

    const meta = await headObject("archives", "ok.gz");
    expect(meta).toMatchObject({ exists: true, size: payload.byteLength, contentType: "application/gzip" });

    const data = await downloadObject("archives", "ok.gz");
    expect(Buffer.compare(data, payload)).toBe(0);
  });

  it("lists and deletes objects cleanly", async () => {
    globalThis.fetch = vi.fn(async (url, init) => {
      if (String(url).includes("/list/")) {
        expect(init.method).toBe("POST");
        return new Response(JSON.stringify([{ name: "a.jsonl.gz" }]), { status: 200 });
      }
      expect(init.method).toBe("DELETE");
      return new Response(JSON.stringify([{ name: "a.jsonl.gz" }]), { status: 200 });
    });

    const listed = await listObjects("archives", "requestDetails");
    expect(listed).toHaveLength(1);
    const del = await deleteObjects("archives", ["requestDetails/a.jsonl.gz"]);
    expect(del.ok).toBe(true);
    expect(del.deleted).toHaveLength(1);
  });
});
