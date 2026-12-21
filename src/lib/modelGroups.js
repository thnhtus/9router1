/**
 * Model Grouping — fingerprint + group utilities for routing resilience (spec 037).
 *
 * Public API (tasks.md):
 *   capabilitySignature(caps) -> string
 *   accuracyTier(entry, fullId, caps) -> "high" | "mid" | "low" | "unknown"
 *   contextBucket(ctx) -> "<128k" | "128k-200k" | "200k-800k" | "800k+"
 *   computeFingerprint(fullId, provider?) -> ModelFingerprint
 *   buildAllGroups(servedModels[]) -> Promise<ModelGroup[]>
 *   similarityScore(a, b) -> 0..100
 *   pickFallbackPeer(failedFp, groups[], exclude=Set) -> FallbackResult | null
 *   filterByRole(groups[], role) -> ModelGroup[]
 *   resolveFallback(comboModels[], failedModel, trace?) -> Promise<string | null>
 *   filterPoolForRole(models[], role) -> Promise<string[]>
 *
 * All functions are fail-open: internal lookups are wrapped, never throw.
 */

import { getCapabilitiesForModel } from "../../open-sse/providers/capabilities.js";
import { readCatalog, matchCatalog, costTier } from "./llmStats.js";

const DEFAULT_CAPS = {
  vision: false, reasoning: false, tools: false, pdf: false,
  audioInput: false, videoInput: false, imageOutput: false,
  audioOutput: false, search: false,
  thinkingFormat: null, thinkingCanDisable: true, thinkingRange: null,
  contextWindow: 128000, maxOutput: 8192
};

// ---------------------------------------------------------------------------
// Internal helpers (fail-open)
// ---------------------------------------------------------------------------

function normalize(fullId) {
  if (!fullId || typeof fullId !== "string") return "";
  return fullId.trim().toLowerCase();
}

function splitFullId(fullId) {
  const parts = normalize(fullId).split("/", 2);
  return parts.length === 2 ? { provider: parts[0], model: parts[1] } : { provider: "", model: parts[0] };
}

function getModelCapabilities(fullId, provider = null) {
  const { provider: p, model } = splitFullId(fullId);
  const prov = provider ?? p;
  if (!prov || !model) return { ...DEFAULT_CAPS };
  try {
    const caps = getCapabilitiesForModel(prov, model);
    return caps && typeof caps === "object" ? { ...DEFAULT_CAPS, ...caps } : { ...DEFAULT_CAPS };
  } catch {
    return { ...DEFAULT_CAPS };
  }
}

// Module-level catalog cache so sync computeFingerprint() can use the catalog loaded by
// async callers (buildAllGroups/resolveFallback/filterPoolForRole) in production,
// where readCatalog() is async and returns a Promise.
let _catalogCache = null;

function getCatalogEntry(fullId, catalog = null) {
  try {
    let c = catalog ?? _catalogCache;
    if (!c || typeof c.then === "function") {
      // Fall back to sync read (works in tests where readCatalog is mocked sync).
      c = readCatalog();
    }
    if (c && typeof c.then === "function") return null; // async, cannot resolve synchronously
    return matchCatalog(fullId, (c?.models || []));
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// capabilitySignature(caps)
// ---------------------------------------------------------------------------

export function capabilitySignature(caps = {}) {
  const c = { ...DEFAULT_CAPS, ...caps };
  const has = (k) => Object.prototype.hasOwnProperty.call(caps, k);
  const flags = [
    c.vision ? "v" : "",
    c.reasoning ? "r" : "",
    c.tools ? "t" : "",
    c.pdf ? "p" : "",
    c.audioInput ? "ai" : "",
    c.videoInput ? "vi" : "",
    c.imageOutput ? "io" : "",
    c.audioOutput ? "ao" : "",
    c.search ? "s" : "",
    (has("thinkingFormat") && c.thinkingFormat) ? `tf:${c.thinkingFormat}` : "",
    (has("thinkingFormat") && c.thinkingFormat && has("thinkingCanDisable") && c.thinkingCanDisable) ? "td" : ""
  ];
  return flags.filter(Boolean).join("+") || "base";
}

// ---------------------------------------------------------------------------
// accuracyTier(entry, fullId, caps)
// ---------------------------------------------------------------------------

export function accuracyTier(entry, fullId, caps = {}) {
  // Priority 1: catalog benchmark fit scores.
  if (entry?.benchmarks) {
    const fs = entry.benchmarks.coding ?? entry.benchmarks.reasoning;
    if (fs != null) {
      if (fs >= 0.85) return "high";
      if (fs >= 0.75) return "mid";
      return "low";
    }
  }
  // Priority 2: cost tier from llmStats.
  try {
    const tier = costTier(fullId, entry);
    if (tier === "premium") return "high";
    if (tier === "mid") return "mid";
    if (tier === "cheap") return "low";
  } catch { /* fall through */ }
  // Missing data → unknown (fail-open).
  return "unknown";
}

// ---------------------------------------------------------------------------
// contextBucket(ctx)
// ---------------------------------------------------------------------------

export function contextBucket(ctx) {
  const n = Number(ctx) || 0;
  if (n >= 800000) return "800k+";
  if (n >= 200000) return "200k-800k";
  if (n >= 128000) return "128k-200k";
  return "<128k";
}

// ---------------------------------------------------------------------------
// computeFingerprint(fullId, provider?) -> ModelFingerprint
// ---------------------------------------------------------------------------

export function computeFingerprint(fullId, provider = null, catalog = null) {
  try {
    const caps = getModelCapabilities(fullId, provider);
    const entry = getCatalogEntry(fullId, catalog);
    const capSig = capabilitySignature(caps);
    const accTier = accuracyTier(entry, fullId, caps);
    const ctxBucket = contextBucket(caps.contextWindow);
    return {
      fullId: normalize(fullId),
      provider: splitFullId(fullId).provider,
      model: splitFullId(fullId).model,
      caps,
      capSig,
      accTier,
      ctxBucket,
      contextWindow: caps.contextWindow,
      groupKey: `${capSig}::${accTier}::${ctxBucket}`
    };
  } catch {
    // Fail-open: minimal fingerprint with unknown tier.
    const caps = { ...DEFAULT_CAPS };
    const capSig = capabilitySignature(caps);
    const ctxBucket = contextBucket(caps.contextWindow);
    return {
      fullId: normalize(fullId),
      provider: splitFullId(fullId).provider,
      model: splitFullId(fullId).model,
      caps,
      capSig,
      accTier: "unknown",
      ctxBucket,
      contextWindow: caps.contextWindow,
      groupKey: `${capSig}::unknown::${ctxBucket}`
    };
  }
}

// ---------------------------------------------------------------------------
// buildAllGroups(servedModels[]) -> Promise<ModelGroup[]>
// ---------------------------------------------------------------------------

export async function buildAllGroups(servedModels = [], catalog = null) {
  const list = Array.isArray(servedModels) ? servedModels : [];
  let cat = catalog;
  if (!cat || typeof cat.then === "function") {
    try { cat = await readCatalog(); } catch { cat = null; }
  }
  if (cat && typeof cat.then !== "function") _catalogCache = cat;
  const byKey = new Map();
  for (const m of list) {
    if (typeof m !== "string" || !m) continue;
    let fp;
    try {
      fp = computeFingerprint(m, null, cat);
    } catch {
      continue; // individual fingerprint failures are skipped
    }
    if (!fp) continue;
    if (!byKey.has(fp.groupKey)) byKey.set(fp.groupKey, { groupKey: fp.groupKey, sample: fp, members: [] });
    byKey.get(fp.groupKey).members.push(fp);
  }
  return Array.from(byKey.values());
}

// ---------------------------------------------------------------------------
// similarityScore(a, b)
// ---------------------------------------------------------------------------

export function similarityScore(a, b) {
  if (!a || !b) return 0;
  let score = 0;
  if (a.capSig === b.capSig) score += 100;
  if (a.accTier !== b.accTier) score -= 10;
  if (a.ctxBucket !== b.ctxBucket) score -= 5;
  return Math.max(0, Math.min(100, score));
}

// ---------------------------------------------------------------------------
// pickFallbackPeer(failedFp, groups[], exclude=Set)
// ---------------------------------------------------------------------------

export function pickFallbackPeer(failedFp, groups = [], exclude = new Set()) {
  const ex = exclude instanceof Set ? exclude : new Set(exclude || []);
  if (!failedFp) return null;
  // 1) Same group first.
  for (const g of groups) {
    if (g.groupKey !== failedFp.groupKey) continue;
    for (const m of g.members || []) {
      if (ex.has(m.fullId)) continue;
      return { model: m.fullId, reason: "same-group", detail: { score: 100, group: g.groupKey } };
    }
  }
  // 2) Similar group (highest similarityScore).
  let best = null;
  let bestScore = -1;
  for (const g of groups) {
    if (g.groupKey === failedFp.groupKey) continue;
    const s = similarityScore(failedFp, g.sample);
    if (s > bestScore) {
      bestScore = s;
      best = { g, s };
    }
  }
  if (best) {
    for (const m of best.g.members || []) {
      if (ex.has(m.fullId)) continue;
      return { model: m.fullId, reason: "similar-group", detail: { score: bestScore, group: best.g.groupKey } };
    }
  }
  // 3) Any available.
  for (const g of groups) {
    for (const m of g.members || []) {
      if (ex.has(m.fullId)) continue;
      return { model: m.fullId, reason: "any-available", detail: { score: 0, group: g.groupKey } };
    }
  }
  return null;
}

// ---------------------------------------------------------------------------
// filterByRole(groups[], role)
// ---------------------------------------------------------------------------

export function filterByRole(groups = [], role) {
  const list = Array.isArray(groups) ? groups : [];
  const pred = (g) => {
    const s = g?.sample || {};
    const caps = s.caps || {};
    if (role === "planning") return Boolean(caps.reasoning) && (s.contextWindow || 0) >= 128000;
    if (role === "execute") return Boolean(caps.tools) && (s.contextWindow || 0) >= 64000;
    if (role === "tool-calling") return Boolean(caps.tools);
    return true; // unknown role → no filtering (fail-open)
  };
  return list.filter(pred);
}

// ---------------------------------------------------------------------------
// resolveFallback(comboModels[], failedModel, trace?)
// ---------------------------------------------------------------------------

export async function resolveFallback(comboModels = [], failedModel, trace = null) {
  try {
    let catalog = null;
    try { catalog = await readCatalog(); } catch { catalog = null; }
    const groups = await buildAllGroups(comboModels, catalog);
    const failedFp = computeFingerprint(failedModel, null, catalog);
    const res = pickFallbackPeer(failedFp, groups, new Set([failedModel]));
    if (res?.model && trace && typeof trace.note === "function") {
      trace.note("group-fallback", {
        from: failedModel,
        to: res.model,
        reason: res.reason,
        fromGroup: failedFp.groupKey,
        toGroup: res.detail?.group,
        score: res.detail?.score
      });
    }
    return res?.model || null;
  } catch {
    return null; // fail-open
  }
}

// ---------------------------------------------------------------------------
// filterPoolForRole(models[], role)
// ---------------------------------------------------------------------------

export async function filterPoolForRole(models = [], role) {
  try {
    const list = Array.isArray(models) ? models : [];
    const groups = await buildAllGroups(list);
    const filtered = filterByRole(groups, role);
    return filtered.flatMap((g) => (g.members || []).map((m) => m.fullId));
  } catch {
    return Array.isArray(models) ? models : [];
  }
}

// ---------------------------------------------------------------------------
// Settings integration (spec 037 T23/T24): modelGrouping.enabled gate
// ---------------------------------------------------------------------------

const DEFAULT_GROUPING_SETTINGS = {
  enabled: true,
  fallbackStrategy: "same-group-then-similar",
  contextBuckets: [128000, 200000, 800000],
  capabilityWeights: { vision: 20, reasoning: 15, tools: 15, search: 5 },
  maxGroupsPerCombo: 10
};

export async function getGroupingSettings() {
  try {
    const { getSettings } = await import("./db/repos/settingsRepo.js");
    const s = await getSettings();
    return { ...DEFAULT_GROUPING_SETTINGS, ...(s?.modelGrouping || {}) };
  } catch {
    return { ...DEFAULT_GROUPING_SETTINGS };
  }
}

export async function isGroupingEnabled() {
  try {
    const s = await getGroupingSettings();
    return Boolean(s?.enabled ?? true);
  } catch {
    return true; // fail-open: grouping on unless explicitly disabled
  }
}
