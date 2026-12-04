import { describe, expect, it, vi, beforeEach } from "vitest";

// Mock KV so pure derivation tests don't touch a DB.
vi.mock("@/lib/db/driver.js", () => {
  const store = new Map();
  return {
    // Emulates the db adapter shape llmStats.js uses: get(sql, params) / run(sql, params) on kv(scope,key,value)
    getAdapter: vi.fn(async () => ({
      get: (_sql, params = []) => {
        const raw = store.get(params[1]);
        return raw === undefined ? null : { value: raw };
      },
      run: (_sql, params = []) => { store.set(params[1], params[2]); },
    })),
    __store: store,
  };
});

import {
  autoLabelsFor, autoRoleMap, deriveRoles, effectiveRoles, isCatalogFresh,
  ROLE_VOCAB, AUTO_TOP_PERCENT, MAX_AUTO_LABELS, CATALOG_FRESH_MS,
  pickWorkerFor, pickPlanner,
} from "@/lib/llmStats.js";
import { getAdapter } from "@/lib/db/driver.js";

const MODEL = (id, scores, inPrice = 1) => ({ id, scores, inPrice, outPrice: 2 });

// Build a catalog where one model is clearly top 1% on `code` by stuffing many worse peers.
function catalogWithTop(model, category, peerCount = 30) {
  const peers = Array.from({ length: peerCount }, (_, i) => MODEL(`peer/${i}`, { [category]: i }));
  return [model, ...peers];
}

describe("autoLabelsFor", () => {
  it("labels a top-10% model by its ranked category", () => {
    const entry = MODEL("m/top-code", { code: 99, general: 10 });
    const catalog = catalogWithTop(entry, "code");
    expect(autoLabelsFor("m/top-code", entry, catalog)).toContain("coding");
  });

  it("falls back to chat when no category hits the top-10%", () => {
    // single-model catalog is too small to rank (MIN_CATEGORY_SIZE guard) → falls back
    const entry = MODEL("m/solo", { code: 50 });
    expect(autoLabelsFor("m/solo", entry, [entry])).toEqual(["chat"]);
  });

  it("appends cheap-fast for a cheap model but never for unknown price", () => {
    const cheap = MODEL("m/cheap", { code: 99 }, 0.1);
    const catalog = catalogWithTop(cheap, "code");
    expect(autoLabelsFor("m/cheap", cheap, catalog)).toContain("cheap-fast");

    const unknown = { id: "m/unk", scores: { code: 99 } }; // no inPrice → unknown tier
    const catalog2 = catalogWithTop(unknown, "code");
    expect(autoLabelsFor("m/unk", unknown, catalog2)).not.toContain("cheap-fast");
  });

  it("caps to MAX_AUTO_LABELS", () => {
    const entry = MODEL("m/all", { code: 99, reasoning: 99, tool_calling: 99, agents: 99, general: 99 });
    const catalog = catalogWithTop(entry, "code");
    expect(autoLabelsFor("m/all", entry, catalog).length).toBeLessThanOrEqual(MAX_AUTO_LABELS);
  });

  it("respects a suppression flag", () => {
    const entry = MODEL("m/off", { code: 99 });
    const catalog = catalogWithTop(entry, "code");
    expect(autoLabelsFor("m/off", entry, catalog, { "m/off": true })).toEqual([]);
  });
});

describe("isCatalogFresh", () => {
  it("treats a recent catalog as fresh and an old/missing one as stale", () => {
    const now = Date.now();
    expect(isCatalogFresh({ fetchedAt: new Date(now - 1000).toISOString() }, now)).toBe(true);
    expect(isCatalogFresh({ fetchedAt: new Date(now - CATALOG_FRESH_MS - 1).toISOString() }, now)).toBe(false);
    expect(isCatalogFresh(null, now)).toBe(false);
  });
});

describe("deriveRoles + effectiveRoles", () => {
  beforeEach(async () => {
    const db = await getAdapter();
    db.run("kv", ["llmStats", "roles", "{}"]);
    db.run("kv", ["llmStats", "rolesAuto", "{}"]);
    db.run("kv", ["llmStats", "autoLabelOff", "{}"]);
  });

  it("writes a full rolesAuto snapshot and never touches roles", async () => {
    const top = MODEL("m/top", { code: 99 }, 0.1);
    const catalog = { models: catalogWithTop(top, "code"), fetchedAt: new Date().toISOString() };
    const db = await getAdapter();
    db.run("kv", ["llmStats", "roles", JSON.stringify({ "m/top": "human" })]);

    const res = await deriveRoles(catalog);
    expect(res.labelled).toBeGreaterThan(0);

    const roles = JSON.parse(db.get("kv", ["llmStats", "roles"])?.value || "{}");
    const auto = JSON.parse(db.get("kv", ["llmStats", "rolesAuto"])?.value || "{}");
    expect(roles).toEqual({ "m/top": "human" }); // manual untouched
    expect(auto["m/top"]).toContain("coding");
  });

  it("effectiveRoles puts manual labels first and omits suppressed auto labels", async () => {
    const db = await getAdapter();
    db.run("kv", ["llmStats", "roles", JSON.stringify({ m1: "custom,reasoning" })]);
    db.run("kv", ["llmStats", "rolesAuto", JSON.stringify({ m1: ["coding", "cheap-fast"], m2: ["chat"] })]);
    db.run("kv", ["llmStats", "autoLabelOff", JSON.stringify({ m2: true })]);

    const eff = await effectiveRoles(["m1", "m2"]);
    expect(eff.m1[0]).toBe("custom");
    expect(eff.m1).toContain("reasoning");
    expect(eff.m1).toContain("coding"); // auto appended, no duplicate
    expect(eff.m2).toEqual([]); // suppressed → no auto labels; no manual
  });
});

describe("pickWorkerFor / pickPlanner", () => {
  const freshCatalog = (models) => ({ models, fetchedAt: new Date().toISOString() });

  it("returns null (no opinion) when no need, stale catalog, or <2 catalogued workers", () => {
    const catalog = freshCatalog([MODEL("a/m", { code: 99 }), MODEL("b/m", { code: 10 })]);
    expect(pickWorkerFor({ need: null, workers: ["a/m", "b/m"], catalog })).toBeNull();
    expect(pickWorkerFor({ need: "coding", workers: ["a/m", "b/m"], catalog, fresh: false })).toBeNull();
    expect(pickWorkerFor({ need: "coding", workers: ["a/m"], catalog })).toBeNull();
  });

  it("overrules planner pick when another worker is a stronger coding fit", () => {
    const strong = MODEL("gh/strong", { code: 99, reasoning: 20 }, 2);
    const weak = MODEL("gh/weak", { code: 10, reasoning: 99 }, 0.1);
    const catalog = freshCatalog(catalogWithTop(strong, "code").concat([weak]));
    const roles = { "gh/strong": ["coding"], "gh/weak": ["reasoning", "cheap-fast"] };
    const res = pickWorkerFor({ need: "coding", level: 3, proposed: "gh/weak", workers: ["gh/weak", "gh/strong"], catalog, roles, load: {} });
    expect(res?.worker).toBe("gh/strong");
    expect(res?.resolution).toBe("overruled");
    expect(res?.reason).toMatch(/over gh\/weak/);
  });

  it("falls back (and states it) when no worker carries the needed label", () => {
    const a = MODEL("a/m", { general: 99 }, 0.1);
    const b = MODEL("b/m", { general: 80 }, 2);
    const catalog = freshCatalog(catalogWithTop(a, "general").concat([b]));
    const roles = { "a/m": ["chat", "cheap-fast"], "b/m": ["chat"] };
    const res = pickWorkerFor({ need: "coding", level: 3, workers: ["a/m", "b/m"], catalog, roles, load: {} });
    expect(res?.resolution).toBe("fell-back");
    expect(res?.reason).toMatch(/no coding worker ranked/);
  });

  it("pickPlanner prefers a reasoning-labelled worker, else highest fit", () => {
    const r = MODEL("gh/reasoner", { reasoning: 99, code: 10 }, 2);
    const c = MODEL("gh/coder", { reasoning: 10, code: 99 }, 0.1);
    const catalog = freshCatalog(catalogWithTop(r, "reasoning").concat([c]));
    const roles = { "gh/reasoner": ["reasoning"], "gh/coder": ["coding", "cheap-fast"] };
    expect(pickPlanner(["gh/coder", "gh/reasoner"], catalog.models, roles, { fresh: true })).toBe("gh/reasoner");
  });
});
