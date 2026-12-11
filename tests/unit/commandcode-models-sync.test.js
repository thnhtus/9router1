// Route-level acceptance for CommandCode model sync:
//   GET/POST /api/providers/[connectionId]/models → public catalog → custom store
// Regression: commandcode was missing from PROVIDER_MODELS_CONFIG, so both
// listing and sync 400'd with "does not support models listing" even though
// https://api.commandcode.ai/provider/v1/models is a live public endpoint.
// Self-isolating: DATA_DIR points at a temp dir; upstream fetch is stubbed.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";

// The route uses the native global fetch (config-driven GET path), so stub it.
const stub = vi.hoisted(() => ({ mode: "ok", calls: [] }));
const nativeFetch = globalThis.fetch;
stub.catalog = {
  data: [
    { id: "deepseek/deepseek-v4-pro", name: "DeepSeek V4 Pro", context_length: 1048576 },
    { id: "recursive/flint-v1.1:free", name: "Flint 1.1", context_length: 262144 },
    { id: "meta/muse-ember-1.1:free", name: "Muse Ember 1.1", context_length: 1048576 },
    { id: "some/embed-model", name: "Embed", context_length: 8192 },
  ],
};

beforeEach(() => {
  stub.mode = "ok";
  stub.calls.length = 0;
  globalThis.fetch = async (url, options) => {
    const u = String(url);
    stub.calls.push({ url: u, options });
    if (u.includes("api.commandcode.ai/provider/v1/models")) {
      if (stub.mode === "error") return new Response("boom", { status: 500 });
      if (stub.mode === "empty") return Response.json({ data: [] });
      return Response.json(stub.catalog);
    }
    return nativeFetch(url, options);
  };
});

const originalDataDir = process.env.DATA_DIR;
let GET;
let POST;
let createProviderConnection;
let getCustomModels;

beforeAll(async () => {
  process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "9router-commandcode-sync-"));
  vi.resetModules();
  ({ GET, POST } = await import("@/app/api/providers/[id]/models/route.js"));
  ({ createProviderConnection, getCustomModels } = await import("@/models/index.js"));
});

afterAll(async () => {
  globalThis.fetch = nativeFetch;
  fs.rmSync(process.env.DATA_DIR, { recursive: true, force: true });
  if (originalDataDir === undefined) delete process.env.DATA_DIR;
  else process.env.DATA_DIR = originalDataDir;
});

let n = 0;
async function seedCommandCode() {
  n += 1;
  // commandcode connections carry no `name` in the wild (key identity is the
  // apiKey itself), so each seed row stays distinct in the temp DB.
  return createProviderConnection({
    provider: "commandcode",
    authType: "apikey",
    apiKey: `user_test_key_${n}`,
    testStatus: "active",
  });
}

const call = (fn, id) =>
  fn(new Request(`http://localhost/api/providers/${id}/models`, { method: "POST" }), {
    params: Promise.resolve({ id }),
  });

describe("commandcode models listing", () => {
  it("resolves the live catalog with the CLI identity headers", async () => {
    const conn = await seedCommandCode();
    const res = await call(GET, conn.id);
    expect(res.status).toBe(200);
    const data = await res.json();
    expect(data.models.map((m) => m.id)).toEqual([
      "deepseek/deepseek-v4-pro",
      "recursive/flint-v1.1:free",
      "meta/muse-ember-1.1:free",
      "some/embed-model",
    ]);
    const flint = data.models.find((m) => m.id === "recursive/flint-v1.1:free");
    expect(flint.name).toBe("Flint 1.1");
    expect(flint.contextLength).toBe(262144);
    // The connection's key is sent as Bearer but must never be echoed back.
    expect(stub.calls[0].options.headers.Authorization).toBe(`Bearer user_test_key_${n}`);
    expect(stub.calls[0].options.headers["x-command-code-version"]).toBe("1.88.0");
    expect(JSON.stringify(data)).not.toContain("user_test_key");
  });

  it("upstream failure → 500, not a silent empty list", async () => {
    stub.mode = "error";
    const conn = await seedCommandCode();
    const res = await call(GET, conn.id);
    expect(res.status).toBe(500);
    const data = await res.json();
    expect(data.error).toMatch(/500/);
  });
});

describe("commandcode models sync (POST)", () => {
  it("adds only non-static chat models; embeds are skipped", async () => {
    const conn = await seedCommandCode();
    const res = await call(POST, conn.id);
    expect(res.status).toBe(200);
    const data = await res.json();
    // deepseek/deepseek-v4-pro is in the static registry catalog → skipped;
    // the two :free models are new; the embed model is filtered out.
    expect(data.added).toBe(2);
    expect(data.total).toBe(4);

    const stored = (await getCustomModels()).filter((m) => m.providerAlias === "commandcode");
    expect(stored.map((m) => m.id).sort()).toEqual([
      "meta/muse-ember-1.1:free",
      "recursive/flint-v1.1:free",
    ]);
    expect(stored.every((m) => m.type === "llm")).toBe(true);
  });

  it("second sync is idempotent (added=0)", async () => {
    const conn = await seedCommandCode();
    await call(POST, conn.id);
    const res = await call(POST, conn.id);
    expect(res.status).toBe(200);
    const data = await res.json();
    expect(data.added).toBe(0);
  });

  it("empty upstream catalog → unchanged, custom store untouched", async () => {
    stub.mode = "empty";
    const conn = await seedCommandCode();
    const res = await call(POST, conn.id);
    expect(res.status).toBe(200);
    const data = await res.json();
    expect(data).toMatchObject({ success: true, added: 0, total: 0, unchanged: true });
  });
});
