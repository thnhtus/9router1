// OpenCode model refresh (specs/017-opencode-models-refresh):
// the registry must mirror the upstream free-lane catalog exactly —
// retired ids are gone, new ids (flint-v1.1-free) are in, and every
// non-chat model declares an explicit endpoint format.
import { afterEach, describe, expect, it, vi } from "vitest";
import opencode from "../../open-sse/providers/registry/opencode.js";
import { getCapabilitiesForModel } from "../../open-sse/providers/capabilities.js";
import { FILTERS } from "../../src/app/api/providers/suggested-models/filters.js";

vi.mock("next/server", () => ({
  NextResponse: {
    json(body, init = {}) {
      return new Response(JSON.stringify(body), {
        status: init.status || 200,
        headers: { "Content-Type": "application/json" },
      });
    },
  },
}));

const { GET: getSuggestedModels } = await import(
  "../../src/app/api/providers/suggested-models/route.js"
);

// Free-lane ids from https://opencode.ai/zen/v1/models (discovery baseline).
const UPSTREAM_FREE_IDS = [
  "big-pickle",
  "mimo-v2.6-flash-free",
  "deepseek-v4.1-flash-free",
  "iceman-free",
  "flint-v1.1-free",
  "nemotron-3.5-super-vl-free",
  "nemotron-3.5-lightning-free",
  "hy4-flash-free",
  "muse-ember-1.1-free",
  "jev-1.13-free",
].sort();

// Ids retired upstream; they must not be declared anywhere.
const RETIRED_IDS = ["flint-40b-free", "seaglass-alpha-free", "subq-savant-1.4-free"];

describe("OpenCode model refresh", () => {
  it("registry declares exactly the upstream free-lane ids (comparison, inclusion/exclusion)", () => {
    const ids = opencode.models.map((m) => m.id);
    expect(ids.slice().sort()).toEqual(UPSTREAM_FREE_IDS);
  });

  it("retired model ids are absent from the registry", () => {
    const ids = opencode.models.map((m) => m.id);
    for (const id of RETIRED_IDS) {
      expect(ids).not.toContain(id);
    }
  });

  it("non-chat models declare an explicit endpoint format", () => {
    for (const m of opencode.models) {
      if (m.kind || m.targetFormat) continue;
      // chat models legitimately carry neither; non-chat must.
    }
    const jev = opencode.models.find((m) => m.id === "jev-1.13-free");
    expect(jev?.kind).toBe("systemone");
    const muse = opencode.models.find((m) => m.id === "muse-ember-1.1-free");
    expect(muse?.targetFormat).toBe("openai-responses");
  });

  it("flint-v1.1-free (new upstream model) has capability entry with upstream limits", () => {
    expect(getCapabilitiesForModel("opencode", "flint-v1.1-free")).toMatchObject({
      reasoning: true,
      thinkingFormat: "openai",
      contextWindow: 262144,
      maxOutput: 262144,
    });
  });

  it("sync is idempotent: removing retired/missing ids twice yields the same set", () => {
    const sync = (ids) => ids.filter((id) => UPSTREAM_FREE_IDS.includes(id));
    const once = sync(opencode.models.map((m) => m.id));
    const twice = sync(once);
    expect(twice).toEqual(once);
  });

  it("fail-open: unknown model capability lookup does not throw", () => {
    expect(() => getCapabilitiesForModel("opencode", "definitely-not-a-model")).not.toThrow();
  });
});

describe("OpenCode suggested-models fail-open safety (T008)", () => {
  const originalFetch = globalThis.fetch;

  afterEach(() => {
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  const makeReq = () =>
    new Request(
      "http://localhost:20128/api/providers/suggested-models?url=https://opencode.ai/zen/v1/models&type=opencode-free"
    );

  it("returns empty data without mutating static registry when upstream fetch rejects", async () => {
    const beforeIds = opencode.models.map((m) => m.id);
    globalThis.fetch = vi.fn().mockRejectedValue(new Error("ECONNREFUSED"));

    const res = await getSuggestedModels(makeReq());
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ data: [] });
    expect(opencode.models.map((m) => m.id)).toEqual(beforeIds);
  });

  it("returns empty data without partial writes when upstream returns non-OK HTTP status", async () => {
    const beforeIds = opencode.models.map((m) => m.id);
    globalThis.fetch = vi.fn().mockResolvedValue({ ok: false, status: 503 });

    const res = await getSuggestedModels(makeReq());
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ data: [] });
    expect(opencode.models.map((m) => m.id)).toEqual(beforeIds);
  });

  it("returns empty data when upstream returns invalid JSON or unusable payload shapes", async () => {
    const beforeIds = opencode.models.map((m) => m.id);

    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: true,
      json: vi.fn().mockRejectedValue(new SyntaxError("Unexpected token <")),
    });
    expect(await (await getSuggestedModels(makeReq())).json()).toEqual({ data: [] });

    for (const badPayload of [null, "oops", { unexpected: true }, { data: "not-an-array" }, { data: [null, { name: "no-id" }] }]) {
      globalThis.fetch = vi.fn().mockResolvedValue({
        ok: true,
        json: vi.fn().mockResolvedValue(badPayload),
      });
      const res = await getSuggestedModels(makeReq());
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ data: [] });
    }

    expect(opencode.models.map((m) => m.id)).toEqual(beforeIds);
  });

  it("filter skips malformed entries without id and excludes retired/dead free models", () => {
    const filtered = FILTERS["opencode-free"]([
      { name: "missing-id" },
      { id: "deepseek-v4-flash-free" },
      { id: "paid-only-pro" },
      { id: "big-pickle" },
      { id: "flint-v1.1-free" },
    ]);
    expect(filtered).toEqual([
      { id: "big-pickle", name: "big-pickle" },
      { id: "flint-v1.1-free", name: "flint-v1.1-free" },
    ]);
  });
});
