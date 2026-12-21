// LLM Stats (llm-stats.com) catalog over its hosted MCP server, matched to the models
// this router can actually serve. Output feeds per-model "profiles" that the Smart Router
// hands to Jev as choice criteria, so Jev can pick the cheapest model fit for a request.
import { getAdapter } from "@/lib/db/driver.js";
import { parseJson } from "@/lib/db/helpers/jsonCol.js";

export const LLM_STATS_MCP_URL = "https://mcp.llm-stats.com/mcp";
export const LLM_STATS_REST_URL = "https://api.llm-stats.com/stats/v1/models";
const KV_SCOPE = "llmStats";
const PAGE_LIMIT = 200;
const MAX_PAGES = 5;

async function rpc(url, key, sessionId, id, method, params) {
  const res = await fetch(url, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${key}`,
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      ...(sessionId ? { "mcp-session-id": sessionId } : {}),
    },
    body: JSON.stringify({ jsonrpc: "2.0", ...(id != null ? { id } : {}), method, params }),
    signal: AbortSignal.timeout(30000),
  });
  if (!res.ok) throw new Error(`llm-stats MCP ${method}: HTTP ${res.status} ${(await res.text()).slice(0, 200)}`);
  const sid = res.headers.get("mcp-session-id") || sessionId;
  if (id == null) return { sid };
  const text = await res.text();
  // Streamable HTTP answers either plain JSON or an SSE stream of `data:` lines.
  const payloads = (res.headers.get("content-type") || "").includes("event-stream")
    ? text.split("\n").filter((l) => l.startsWith("data:")).map((l) => l.slice(5).trim())
    : [text];
  for (const p of payloads) {
    let msg;
    try { msg = JSON.parse(p); } catch { continue; }
    if (msg.id !== id) continue;
    if (msg.error) throw new Error(`llm-stats MCP ${method}: ${msg.error.message || JSON.stringify(msg.error)}`);
    return { sid, result: msg.result };
  }
  throw new Error(`llm-stats MCP ${method}: no response`);
}

function toolJson(result) {
  if (result?.isError) throw new Error(result.content?.[0]?.text || "llm-stats tool error");
  if (result?.structuredContent) return result.structuredContent;
  for (const c of result?.content || []) {
    if (c.type !== "text") continue;
    try { return JSON.parse(c.text); } catch { /* markdown summary, try next part */ }
  }
  throw new Error("llm-stats list-models returned no JSON payload");
}

function slim(m) {
  const priced = (m.providers || []).filter((p) => p.input_price_per_m != null);
  const min = (k) => (priced.length ? Math.min(...priced.map((p) => p[k] ?? Infinity)) : null);
  return {
    id: m.id,
    name: m.name,
    org: m.organization?.name || "",
    scores: m.top_scores || {},
    inPrice: min("input_price_per_m"),
    outPrice: min("output_price_per_m"),
    context: m.context_window ?? null,
  };
}

/** Pull the full catalog through the MCP `list-models` tool. */
export async function fetchCatalogViaMcp(apiKey, url = LLM_STATS_MCP_URL) {
  const { sid } = await rpc(url, apiKey, null, 1, "initialize", {
    protocolVersion: "2025-03-26",
    capabilities: {},
    clientInfo: { name: "9router", version: "1" },
  });
  await rpc(url, apiKey, sid, null, "notifications/initialized", {}).catch(() => {});
  const models = [];
  let cursor;
  for (let page = 0; page < MAX_PAGES; page++) {
    const { result } = await rpc(url, apiKey, sid, 2 + page, "tools/call", {
      name: "list-models",
      arguments: { limit: PAGE_LIMIT, ...(cursor ? { cursor } : {}) },
    });
    const data = toolJson(result);
    models.push(...(data.models || []).map(slim));
    cursor = data.next_cursor;
    if (!cursor) break;
  }
  return models;
}

/** Same catalog via REST (same key, same ModelSummary shape). */
export async function fetchCatalogViaRest(apiKey, url = LLM_STATS_REST_URL) {
  const models = [];
  let cursor;
  for (let page = 0; page < MAX_PAGES; page++) {
    const u = new URL(url);
    u.searchParams.set("limit", String(PAGE_LIMIT));
    if (cursor) u.searchParams.set("cursor", cursor);
    const res = await fetch(u, { headers: { Authorization: `Bearer ${apiKey}` }, signal: AbortSignal.timeout(30000) });
    if (!res.ok) throw new Error(`llm-stats REST: HTTP ${res.status} ${(await res.text()).slice(0, 200)}`);
    const data = await res.json();
    models.push(...(data.models || []).map(slim));
    cursor = data.next_cursor;
    if (!cursor) break;
  }
  return models;
}

/** MCP first; the hosted MCP server has failed its own output validation before, so fall back to REST. */
export async function fetchCatalog(apiKey) {
  try {
    return { source: "mcp", models: await fetchCatalogViaMcp(apiKey) };
  } catch (mcpErr) {
    try {
      return { source: "rest", models: await fetchCatalogViaRest(apiKey), mcpError: mcpErr.message.slice(0, 200) };
    } catch (restErr) {
      throw new Error(`MCP: ${mcpErr.message.slice(0, 200)} | REST: ${restErr.message}`);
    }
  }
}

export const readCatalog = () => kvGet("catalog", null);

export async function writeCatalog(models, source) {
  const value = { fetchedAt: new Date().toISOString(), source, models };
  await kvSet("catalog", value);
  return value;
}

// "cc/claude-opus-4-5-20251101:free" → "claude-opus-4-5"
export function normalizeModelId(id) {
  let s = String(id || "").toLowerCase().replace(/^.*\//, "").replace(/:[a-z]+$/, "").replace(/[._ ]/g, "-");
  const SUFFIX = /-(\d{8}|\d{4}-\d{2}-\d{2}|free|latest|preview|high|medium|low|minimal|xhigh|thinking)$/;
  while (SUFFIX.test(s)) s = s.replace(SUFFIX, "");
  return s;
}

export function isFreeModel(id) {
  return /(^|[-:/])free($|[-:])/i.test(String(id));
}

/** Exact normalized id, else the longest catalog id that prefixes ours (or vice versa). */
export function matchCatalog(modelId, catalog) {
  const n = normalizeModelId(modelId);
  if (!n) return null;
  let best = null;
  for (const c of catalog) {
    const cn = normalizeModelId(c.id);
    if (cn === n) return c;
    if ((n.startsWith(cn + "-") || cn.startsWith(n + "-")) && (!best || cn.length > normalizeModelId(best.id).length)) best = c;
  }
  return best;
}

export function costTier(modelId, entry) {
  if (isFreeModel(modelId)) return "free";
  const p = entry?.inPrice;
  if (p == null) return "unknown";
  if (p <= 0.5) return "cheap";
  if (p <= 3) return "mid";
  return "premium";
}

// Raw scores mix scales (productivity 1822 next to science 0.9), so Jev can't compare them.
// Rank each score against every catalog model in that category instead.
const MIN_CATEGORY_SIZE = 20; // smaller categories give noisy ranks
const rankCache = new WeakMap();

// --- Auto-label vocabulary (FR-001..FR-006) ---
// A label is a routing hint derived from ranking, never a capability guarantee.
export const ROLE_VOCAB = ["coding", "reasoning", "agent", "chat"];
export const ROLE_CATEGORIES = {
  coding: ["code"],
  reasoning: ["reasoning"],
  agent: ["tool_calling", "agents"],
  chat: ["general", "language", "knowledge"],
};
export const AUTO_TOP_PERCENT = 10; // attach a capability label only inside the top 10% (FR-003)
export const MAX_AUTO_LABELS = 3; // keeps assignment unambiguous (FR-006)
export const CHEAP_FAST_TIERS = ["free", "cheap"]; // "unknown" is never cheap (FR-005)
export const CATALOG_FRESH_MS = 7 * 86_400_000; // 7 days; older ranking is stale (FR-019)
export const TIER_RANK = { free: 0, cheap: 1, mid: 2, unknown: 3, premium: 4 }; // cheaper first (FR-016)


function categoryValues(catalog) {
  if (!Array.isArray(catalog)) return {};
  let by = rankCache.get(catalog);
  if (!by) {
    by = {};
    for (const e of catalog) for (const [k, v] of Object.entries(e?.scores || {})) if (Number.isFinite(v)) (by[k] ??= []).push(v);
    rankCache.set(catalog, by);
  }
  return by;
}

/** [[category, topPercent]] best first, e.g. [["reasoning", 3], ...] ("top 3%"). */
export function scoreRanks(entry, catalog) {
  const by = categoryValues(catalog);
  const out = [];
  for (const [k, v] of Object.entries(entry?.scores || {})) {
    const vals = by[k];
    if (!Number.isFinite(v) || !vals || vals.length < MIN_CATEGORY_SIZE) continue;
    const above = vals.filter((x) => x > v).length;
    out.push([k, Math.max(1, Math.ceil(((above + 1) / vals.length) * 100))]);
  }
  return out.sort((a, b) => a[1] - b[1]);
}

// Jev's level bands → the catalog categories that decide them (ranks are percentiles, lower = better).
export const LEVEL_CATEGORIES = {
  "L1-L2": ["general", "language", "knowledge"],
  "L3-L4": ["code", "reasoning", "agents", "tool_calling"],
};

/** 0-100 (higher = better): mean of (100 - top%) over the band's categories; null when none are ranked. */
export function fitScore(entry, catalog, band) {
  if (!entry) return null;
  const ranks = scoreRanks(entry, catalog).filter(([k]) => LEVEL_CATEGORIES[band].includes(k));
  if (!ranks.length) return null;
  return Math.round(ranks.reduce((sum, [, p]) => sum + (100 - p), 0) / ranks.length);
}

export function suggestRole(entry, catalog) {
  return (entry ? scoreRanks(entry, catalog) : [])[0]?.[0] || "general";
}

/** One line Jev reads per model: role (only when set by the user), cost tier, price, category ranks. */
export function buildProfile(modelId, entry, role, catalog) {
  const tier = costTier(modelId, entry);
  const parts = role ? [`role: ${role}`, `cost: ${tier}`] : [`cost: ${tier}`];
  // Same L1–L4 scale as the route instruction in src/sse/services/systemoneRouter.js.
  const fits = { free: "L1-L2", cheap: "L1-L2", mid: "L2-L3", premium: "L3-L4" }[tier];
  if (fits) parts.push(`fits ${fits}`);
  if (tier !== "free" && entry?.inPrice != null) parts.push(`price $${entry.inPrice}/$${entry.outPrice ?? "?"} per 1M in/out`);
  const top = entry ? scoreRanks(entry, catalog).slice(0, 4) : [];
  if (top.length) parts.push(`rank ${top.map(([k, p]) => `${k} top ${p}%`).join(", ")}`);
  if (!entry) parts.push("no catalog match");
  for (const band of Object.keys(LEVEL_CATEGORIES)) {
    const score = fitScore(entry, catalog, band);
    if (score != null) parts.push(`fit ${band}: ${score}/100`);
  }
  return parts.join("; ");
}

async function kvGet(key, fallback) {
  const db = await getAdapter();
  const row = db.get(`SELECT value FROM kv WHERE scope = ? AND key = ?`, [KV_SCOPE, key]);
  return row ? parseJson(row.value, fallback) : fallback;
}

async function kvSet(key, value) {
  const db = await getAdapter();
  db.run(
    `INSERT INTO kv(scope, key, value) VALUES(?, ?, ?) ON CONFLICT(scope, key) DO UPDATE SET value = excluded.value`,
    [KV_SCOPE, key, JSON.stringify(value)],
  );
}

// Server-side only: never return the key from an API route.
export const getApiKey = () => kvGet("apiKey", null);
export const setApiKey = (key) => kvSet("apiKey", key || null);
/** { "<routed model>": "<role>" } set on the dashboard. Only the user writes this key. */
export const readRoles = () => kvGet("roles", {});
export const writeRoles = (roles) => kvSet("roles", roles);
/** { "<routed model>": ["<label>", ...] } derived from ranking. Only derivation writes this key. */
export const readAutoRoles = () => kvGet("rolesAuto", {});
export const writeAutoRoles = (rolesAuto) => kvSet("rolesAuto", rolesAuto);
/**
 * Sentinel inside an `autoLabelOff[id]` array meaning "every automatic label is suppressed".
 * A plain array of label names suppresses only those labels.
 */
export const ALL_AUTO_LABELS = "*";
/** { "<model>": ["<label>", ...] | true } — automatic labels the user turned off for that model. */
export const readAutoLabelOff = () => kvGet("autoLabelOff", {});
export const writeAutoLabelOff = (off) => kvSet("autoLabelOff", off);

/**
 * Jev choice criteria for a combo: model → profile line, or null when nothing is known
 * (Jev then falls back to its own knowledge of the model). Never throws.
 */
export async function getRoutingProfiles(models) {
  const out = {};
  try {
    const catalog = await readCatalog();
    const roles = await readRoles();
    if (catalog?.models) {
      for (const m of models) {
        const entry = matchCatalog(m, catalog.models);
        const profile = buildProfile(m, entry, roles[m], catalog.models);
        out[m] = profile || null;
      }
    }
  } catch { /* fail open: Jev routes on cost tier + its own knowledge */ }
  return out;
}

/** { model: cost tier } for grouping Jev's probabilities; "unknown" when uncatalogued. */
export async function getModelTiers(models) {
  const out = {};
  try {
    const catalog = await readCatalog();
    for (const m of models) out[m] = costTier(m, catalog?.models ? matchCatalog(m, catalog.models) : null);
  } catch { /* fail open: no grouping */ }
  return out;
}

// C: the formula picks the model, Jev only grades the task level.
// Allowed cost tiers per level, cheapest first (paid models only for L3-L4).
export const LEVEL_TIERS = {
  1: ["free", "cheap"],
  2: ["free", "cheap"],
  3: ["free", "cheap", "mid", "unknown"],
  4: ["free", "cheap", "mid", "premium", "unknown"],
};
export const FIT_SPREAD = 10; // models within 10 fit points of the best share the load

/**
 * Pure pick: among catalogued candidates in the level's allowed tiers, take the best fit
 * for the level's band, then a random one within FIT_SPREAD of it (spreads providers).
 * `exclude` (models that just failed) is honoured unless it would empty the pool.
 * Returns { choice, peers } or null when fewer than 2 candidates are catalogued
 * (combo-of-combos like auto, or no catalog) so the caller keeps Jev's own pick.
 */
export function pickByLevel(models, level, catalog, random = Math.random, exclude = null) {
  if (!Array.isArray(catalog) || !(level >= 1 && level <= 4)) return null;
  const band = level <= 2 ? "L1-L2" : "L3-L4";
  const known = [];
  for (const m of models) {
    const entry = matchCatalog(m, catalog);
    if (entry) known.push({ m, tier: costTier(m, entry), s: fitScore(entry, catalog, band) ?? 0 });
  }
  if (known.length < 2) return null;
  const healthy = exclude?.size ? known.filter((x) => !exclude.has(x.m)) : known;
  const choose = (list) => {
    const allowed = list.filter((x) => LEVEL_TIERS[level].includes(x.tier));
    const pool = allowed.length ? allowed : list; // nothing cheap enough: best of the rest
    const best = Math.max(...pool.map((x) => x.s));
    const near = pool.filter((x) => x.s >= best - FIT_SPREAD).map((x) => x.m);
    return { choice: near[Math.floor(random() * near.length)], peers: near };
  };
  return choose(healthy.length ? healthy : known);
}

// --- Phase 1: auto-label derivation + ranking-driven assignment (spec 001-orchestration-auto-roles) ---

/** { [category]: topPercent } — the "top N%" form of scoreRanks (lower = better). */
export function ranksTop(entry, catalog) {
  return Object.fromEntries(scoreRanks(entry, catalog));
}

/** Ranking data older than the freshness window (or absent) is stale, never an error (FR-019). */
export function isCatalogFresh(catalog, now = Date.now()) {
  const at = Date.parse(catalog?.fetchedAt || "");
  return Number.isFinite(at) && now - at <= CATALOG_FRESH_MS;
}

/** Best (lowest) top% across a label's categories; null when none of them is ranked. */
function bestRank(ranks, categories) {
  let best = null;
  for (const c of categories || []) {
    const p = ranks[c];
    if (Number.isFinite(p) && (best == null || p < best)) best = p;
  }
  return best;
}

/**
 * Automatic labels for one catalog entry: qualifying capabilities strongest-first, `chat` when
 * none qualifies (FR-004), `cheap-fast` appended when the tier is free/cheap (FR-005/006). Pure.
 */
export function autoLabelsFor(modelId, entry, catalog, off = {}) {
  if (!entry) return [];
  const suppressed = off?.[modelId];
  if (suppressed === true || (Array.isArray(suppressed) && suppressed.includes(ALL_AUTO_LABELS))) return [];
  const ranks = ranksTop(entry, catalog);
  const caps = [];
  for (const label of ROLE_VOCAB) {
    if (label === "chat") continue; // fallback only, never a top-10% claim
    const top = bestRank(ranks, ROLE_CATEGORIES[label]);
    if (top != null && top <= AUTO_TOP_PERCENT) caps.push([label, top]);
  }
  caps.sort((a, b) => a[1] - b[1]);
  const cheapFast = CHEAP_FAST_TIERS.includes(costTier(modelId, entry));
  const room = Math.max(MAX_AUTO_LABELS - (cheapFast ? 1 : 0), 1);
  const dropped = new Set(Array.isArray(suppressed) ? suppressed : []);
  const labels = caps.slice(0, room).map(([label]) => label).filter((l) => !dropped.has(l));
  if (!labels.length) labels.push("chat");
  if (cheapFast && !dropped.has("cheap-fast")) labels.push("cheap-fast");
  return labels.filter((l) => !dropped.has(l)).slice(0, MAX_AUTO_LABELS);
}

/** { models, fetchedAt } wrapper or a bare models array → { models, fetchedAt } (null when absent). */
function catalogModels(catalog) {
  if (Array.isArray(catalog)) return { models: catalog, fetchedAt: catalog.fetchedAt || null };
  return { models: catalog?.models, fetchedAt: catalog?.fetchedAt || null };
}

/** modelId → labels for every catalog entry, honouring suppressions (FR-010/FR-011). Pure. */
export function autoRoleMap(catalog, off = {}) {
  const { models } = catalogModels(catalog);
  const out = {};
  for (const entry of models || []) {
    const labels = autoLabelsFor(entry.id, entry, models, off);
    if (labels.length) out[entry.id] = labels;
  }
  return out;
}

/**
 * Recompute `rolesAuto` from a catalog snapshot — a full write, so labels the data no longer
 * supports disappear (FR-009). Never touches the manual `roles` key (FR-008).
 */
export async function deriveRoles(catalog) {
  const { models } = catalogModels(catalog);
  if (!Array.isArray(models) || !models.length) return { labelled: 0, skipped: 0, roles: {} };
  const off = await readAutoLabelOff();
  // Suppressions are stored against the RUNTIME id the dashboard row shows
  // (`cmc/deepseek/…`), while rolesAuto is keyed by the catalog id (`deepseek-…`).
  // Re-key them here or a suppressed model silently regains its labels on every derive.
  const offByCatalog = {};
  for (const [id, value] of Object.entries(off || {})) {
    const key = matchCatalog(id, models)?.id || id;
    const prev = offByCatalog[key];
    if (value === true || prev === true) { offByCatalog[key] = true; continue; }
    const merged = new Set([...(Array.isArray(prev) ? prev : []), ...(Array.isArray(value) ? value : [])]);
    if (merged.size) offByCatalog[key] = [...merged];
  }
  const next = autoRoleMap(models, offByCatalog);
  await writeAutoRoles(next);
  return { labelled: Object.keys(next).length, skipped: 0, roles: next };
}

/**
 * model → effective labels: manual first (always wins), automatic appended unless already there,
 * nothing when suppressed or unranked. Never throws (Constitution III).
 */
function splitLabels(value) {
  return String(value || "").split(",").map((s) => s.trim()).filter(Boolean);
}

/** Catalog id for a runtime id (`cmc/x/y` → `y`-ish catalog key), so KV lookups line up. */
function catalogKeyFor(id, catModels) {
  if (!catModels?.length) return [id];
  const entryId = matchCatalog(id, catModels)?.id;
  return entryId && entryId !== id ? [entryId, id] : [id];
}

/**
 * model → effective labels: manual first (always wins), automatic appended unless already there,
 * nothing when suppressed or unranked. Never throws (Constitution III).
 */
export async function effectiveRoles(models = null, catalog = null) {
  try {
    const [manual, automatic, off, cat] = await Promise.all([
      readRoles(), readAutoRoles(), readAutoLabelOff(), catalog ? Promise.resolve(catalog) : readCatalog(),
    ]);
    const catModels = catalogModels(cat).models;
    const ids = models?.length ? models : [...new Set([...Object.keys(manual), ...Object.keys(automatic)])];
    const out = {};
    for (const id of ids) {
      const keys = catalogKeyFor(id, catModels);
      const labels = [...new Set(splitLabels(manual[id]))];
      const dropped = new Set(keys.flatMap((k) => (Array.isArray(off?.[k]) ? off[k] : [])));
      const allOff = keys.some((k) => off?.[k] === true);
      for (const l of keys.flatMap((k) => automatic[k] || [])) {
        if (allOff || dropped.has(l) || dropped.has(ALL_AUTO_LABELS)) continue;
        if (!labels.includes(l)) labels.push(l);
      }
      out[id] = labels;
    }
    return out;
  } catch { return {}; }
}

/** Which label describes a model's assignment; falls back to its strongest non-price label. */
function primaryLabel(labels, need) {
  if (need && labels?.includes(need)) return need;
  return (labels || []).find((l) => l !== "cheap-fast") || null;
}

/** Rank (top %) a role label resolves to: the best rank among the categories that label covers. */
function needRank(top, need) {
  return bestRank(top, ROLE_CATEGORIES[need]);
}

/** Best rank inside FIT_SPREAD, then cheapest tier, then lowest load, then roster order. */
function pickAmongAssignable(candidates, need, load) {
  // Ranks are keyed by catalog category ("code"); the need is a role label ("coding"),
  // so every lookup goes through ROLE_CATEGORIES — reading top[need] directly always missed.
  const ranked = candidates.filter((x) => needRank(x.top, need) != null);
  const best = ranked.length ? Math.min(...ranked.map((x) => needRank(x.top, need))) : null;
  const near = best == null
    ? candidates.filter((x) => x.fit >= Math.max(...candidates.map((c) => c.fit)) - FIT_SPREAD)
    : ranked.filter((x) => needRank(x.top, need) <= best + FIT_SPREAD);
  const pool = near.length ? near : candidates;
  const cheapest = Math.min(...pool.map((x) => TIER_RANK[x.tier] ?? 9));
  const affordable = pool.filter((x) => (TIER_RANK[x.tier] ?? 9) === cheapest);
  const least = Math.min(...affordable.map((x) => load?.[x.id] || 0));
  return affordable.find((x) => (load?.[x.id] || 0) === least);
}

function assignmentResolution(proposed, chosen, matched) {
  if (!matched) return "fell-back";
  if (!proposed) return "ranking-driven";
  return proposed === chosen ? "planner-kept" : "overruled";
}

function assignmentReason(resolution, { need, chosen, label, proposed }) {
  if (resolution === "overruled") {
    return `need=${need} → ${chosen.id} (label=${label || "none"}, top ${needRank(chosen.top, need) ?? "?"}%, tier=${chosen.tier}) over ${proposed}`;
  }
  if (resolution === "fell-back") return `no ${need} worker ranked — fell back to ${chosen.id} (tier=${chosen.tier})`;
  return null;
}

/**
 * Ranking-driven worker for one subtask (contracts/assignment.contract.md). Returns null —
 * "no opinion", the caller keeps today's planner pick — when ranking cannot participate.
 * Deterministic: no randomness, assignments must be reproducible in tests (FR-020).
 */
export function pickWorkerFor(input = {}) {
  const {
    need = null, level = 3, proposed = null, workers = [], catalog = null, roles = {},
    load = {}, exclude = null, fresh = null, now = Date.now(),
  } = input;
  try {
    const { models, fetchedAt } = catalogModels(catalog);
    if (!need || !Array.isArray(models) || !models.length) return null;
    // A bare array carries no timestamp: the caller fetched it, so freshness defaults to fresh
    // unless it says otherwise. FR-019 then restores today's behaviour on stale data.
    if (!(fresh ?? (fetchedAt ? isCatalogFresh({ fetchedAt }, now) : true))) return null;
    const band = level <= 2 ? "L1-L2" : "L3-L4";
    const known = workers.flatMap((id) => {
      const entry = matchCatalog(id, models);
      if (!entry) return [];
      return [{ id, tier: costTier(id, entry), top: ranksTop(entry, models), fit: fitScore(entry, models, band) ?? 0 }];
    });
    if (known.length < 2) return null;

    const healthy = exclude?.size ? known.filter((x) => !exclude.has(x.id)) : known;
    const roster = healthy.length ? healthy : known;
    const priced = roster.filter((x) => LEVEL_TIERS[level].includes(x.tier));
    const pool = priced.length ? priced : roster; // price never empties the worker set (FR-014)

    const matching = pool.filter((x) => (roles?.[x.id] || []).includes(need));
    const chosen = pickAmongAssignable(matching.length ? matching : pool, need, load);
    if (!chosen) return null;

    const label = primaryLabel(roles?.[chosen.id], need);
    const resolution = assignmentResolution(proposed, chosen.id, matching.length > 0);
    return {
      worker: chosen.id, label, rankTop: needRank(chosen.top, need), tier: chosen.tier, proposed, resolution,
      reason: assignmentReason(resolution, { need, chosen, label, proposed }),
    };
  } catch { return null; }
}

/**
 * Best reasoning-fit worker to plan when the combo has none configured (FR-018); null when
 * nothing is ranked, so the caller keeps workers[0] (today's behaviour).
 */
export function pickPlanner(workers = [], catalog = null, roles = {}, opts = {}) {
  const { fresh = null, now = Date.now() } = opts;
  try {
    const { models, fetchedAt } = catalogModels(catalog);
    if (!Array.isArray(models) || !models.length) return null;
    if (!(fresh ?? (fetchedAt ? isCatalogFresh({ fetchedAt }, now) : true))) return null;
    const known = workers.flatMap((id) => {
      const entry = matchCatalog(id, models);
      if (!entry) return [];
      return [{ id, tier: costTier(id, entry), fit: fitScore(entry, models, "L3-L4") ?? 0, reasoning: (roles?.[id] || []).includes("reasoning") }];
    });
    const preferred = known.filter((x) => x.reasoning);
    const pool = preferred.length ? preferred : known;
    if (!pool.length) return null;
    pool.sort((a, b) => b.fit - a.fit || (TIER_RANK[a.tier] ?? 9) - (TIER_RANK[b.tier] ?? 9));
    return pool[0].id;
  } catch { return null; }
}

/**
 * Injection bundle for orchestrate (Constitution I: open-sse never imports src/): one catalog +
 * label snapshot closes over `assign`/`pickPlanner`, so a request pays one read, not one per subtask.
 * Returns null when ranking cannot participate — the handler then behaves exactly as before.
 */
export async function buildOrchestrateAssigner(workers = []) {
  try {
    const catalog = await readCatalog();
    const models = Array.isArray(catalog?.models) ? catalog.models : null;
    if (!models?.length) return null;
    const roles = await effectiveRoles(workers, catalog);
    const fresh = isCatalogFresh(catalog);
    return {
      assign: ({ need, level, proposed, workers: pool, load, exclude } = {}) =>
        pickWorkerFor({ need, level, proposed, workers: pool?.length ? pool : workers, catalog, roles, load, exclude, fresh }),
      pickPlanner: (pool) => pickPlanner(Array.isArray(pool) && pool.length ? pool : workers, catalog, roles, { fresh }),
    };
  } catch { return null; }
}
