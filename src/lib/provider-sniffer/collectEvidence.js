// Multi-source billing evidence collector for Provider Sniffer (spec 051).
// Fail-open invariant: collectEvidence NEVER throws to checkFreeUsable.

import { catalogDetailEvidence } from "./catalogProfile.js";
import { createEvidenceCache } from "./evidenceCache.js";
import {
  detectBillingSignal,
  detectConflicts,
  extractFacts,
  extractQuotes,
  htmlToStructuredText,
  redactSecrets,
  selectChunks,
} from "./htmlEvidence.js";
import { discoverSameSiteBillingUrls } from "./pageDiscovery.js";
import { assertFetchableUrl, fetchSource } from "./sourceFetchers.js";

const DEFAULT_MAX_SOURCES = 6;
const DEFAULT_MAX_CHARS = 12000;
const DEFAULT_TTL_HOURS = 12;
const PER_PROVIDER_CONCURRENCY = 2;

export function buildSourcePlan(candidate, maxSources = DEFAULT_MAX_SOURCES) {
  const cap = Math.max(2, Math.min(10, Number(maxSources) || DEFAULT_MAX_SOURCES));
  const seen = new Set();
  const plan = [];

  const push = (rawUrl, kind) => {
    if (!rawUrl || typeof rawUrl !== "string") return;
    if (plan.length >= cap) return;
    let normalized;
    try {
      const trimmed = rawUrl.trim();
      const u = new URL(trimmed);
      if (u.protocol !== "http:" && u.protocol !== "https:") return;
      u.hash = "";
      normalized = u.pathname === "/" && !u.search && !trimmed.replace(/#.*$/, "").endsWith("/")
        ? `${u.protocol}//${u.host}`
        : u.toString();
    } catch {
      return;
    }
    if (seen.has(normalized)) return;
    seen.add(normalized);
    plan.push({ url: normalized, kind });
  };

  push(candidate?.pricingUrl, "pricing");
  push(candidate?.website, "provider-page");
  if (candidate?.website) {
    try {
      push(new URL("/pricing", candidate.website).toString(), "pricing");
    } catch {
      // ignore invalid website URL
    }
  }

  const curated = catalogDetailEvidence(candidate?.catalogProfile);
  if (curated) push(curated.url, curated.kind);

  return plan;
}

async function runWithConcurrency(items, limit, fn) {
  const results = new Array(items.length);
  let cursor = 0;
  const worker = async () => {
    while (cursor < items.length) {
      const idx = cursor++;
      results[idx] = await fn(items[idx], idx);
    }
  };
  const workers = Array.from({ length: Math.min(limit, items.length) }, () => worker());
  await Promise.all(workers);
  return results;
}

async function fetchOneWithCache(entry, { cache, forceRefresh, ttlHours, fetchCtx }) {
  const fetchedAt = new Date().toISOString();
  try {
    assertFetchableUrl(entry.url);
  } catch (err) {
    return {
      source: {
        url: entry.url,
        requestedUrl: entry.url,
        kind: entry.kind,
        via: "none",
        status: "blocked",
        chars: 0,
        fetchedAt,
        error: redactSecrets(err?.message || "blocked").slice(0, 300),
      },
      links: [],
      offerSignals: [],
      hit: false,
      miss: false,
    };
  }

  if (cache && !forceRefresh) {
    try {
      const cached = cache.get(entry.url);
      if (cached && cached.text) {
        return {
          source: {
            url: entry.url,
            requestedUrl: entry.url,
            kind: entry.kind,
            via: "cache",
            status: "ok",
            chars: cached.text.length,
            fetchedAt: new Date(cached.fetchedAt || Date.now()).toISOString(),
            text: cached.text,
          },
          links: [],
          offerSignals: [],
          hit: true,
          miss: false,
        };
      }
    } catch {
      // fail-safe cache read
    }
  }

  const fetched = await fetchSource(entry.url, fetchCtx);
  if (!fetched.ok || !fetched.text) {
    return {
      source: {
        url: fetched.url || entry.url,
        requestedUrl: entry.url,
        kind: entry.kind,
        via: fetched.via || "none",
        status: fetched.status || "failed",
        chars: 0,
        fetchedAt: fetched.fetchedAt || fetchedAt,
        ...(fetched.error ? { error: redactSecrets(fetched.error).slice(0, 300) } : {}),
      },
      links: [],
      offerSignals: [],
      hit: false,
      miss: true,
    };
  }

  let extractedText = fetched.text;
  let links = [];
  let offerSignals = [];
  if (fetched.isHtml) {
    const structured = htmlToStructuredText(fetched.text, fetched.url || entry.url);
    extractedText = structured.text;
    links = structured.links || [];
    offerSignals = structured.offerSignals || [];
  }
  const safeText = redactSecrets(extractedText);

  if (cache) {
    try {
      cache.set(entry.url, { text: safeText, via: fetched.via, ttlHours });
    } catch {
      // fail-safe cache write
    }
  }

  return {
    source: {
      url: fetched.url || entry.url,
      requestedUrl: entry.url,
      kind: entry.kind,
      via: fetched.via,
      status: "ok",
      chars: safeText.length,
      fetchedAt: fetched.fetchedAt || fetchedAt,
      text: safeText,
    },
    links,
    offerSignals,
    hit: false,
    miss: true,
  };
}

/**
 * Collect, extract, select, and summarize billing evidence for one candidate provider.
 * Always resolves to a structured EvidenceBundle; never throws.
 */
export async function collectEvidence(candidate, opts = {}) {
  const collectedAt = new Date().toISOString();
  const mode = ["free", "auto", "enhanced"].includes(opts.mode) ? opts.mode : "auto";
  const maxSources = Math.max(2, Math.min(10, Number(opts.maxSources) || DEFAULT_MAX_SOURCES));
  const maxChars = Math.max(4000, Math.min(24000, Number(opts.maxChars) || DEFAULT_MAX_CHARS));
  const ttlHours = Math.max(1, Math.min(72, Number(opts.ttlHours) || DEFAULT_TTL_HOURS));
  const forceRefresh = Boolean(opts.forceRefresh);
  const discoveryEnabled = opts.discovery !== false;

  const cache = opts.cache === false ? null : (opts.cache || createEvidenceCache({ ttlHours }));
  const cacheReport = {
    enabled: Boolean(cache),
    hits: 0,
    misses: 0,
    bypassed: forceRefresh,
    ttlHours,
  };

  try {
    const plan = buildSourcePlan(candidate, maxSources);
    const allowGatewayRescue = mode === "enhanced" || mode === "auto";
    const fetchCtx = {
      renderLocalText: opts.renderLocalText,
      fetchFn: opts.fetchFn,
      allowGatewayRescue: mode === "enhanced" ? true : false,
      maxChars,
      maxEntryChars: opts.maxEntryChars || 20000,
    };

    const collected = [];
    const discoveredPages = [];
    const offerSignals = [];

    const firstPass = await runWithConcurrency(plan, PER_PROVIDER_CONCURRENCY, (entry) =>
      fetchOneWithCache(entry, { cache, forceRefresh, ttlHours, fetchCtx }),
    );
    for (const r of firstPass) {
      if (r.hit) cacheReport.hits++;
      if (r.miss) cacheReport.misses++;
      collected.push(r.source);
      if (r.links?.length) discoveredPages.push({ url: r.source.url, links: r.links });
      if (r.offerSignals?.length) offerSignals.push(...r.offerSignals);
    }

    // Same-site link discovery for pricing/billing/FAQ/docs pages.
    if (discoveryEnabled && collected.length < maxSources && discoveredPages.length > 0) {
      const remaining = Math.min(2, maxSources - collected.length);
      const extraUrls = discoverSameSiteBillingUrls({
        baseUrls: plan.map((p) => p.url),
        pages: discoveredPages,
        maxExtra: remaining,
      });
      if (extraUrls.length > 0) {
        const extraPlan = extraUrls.map((url) => ({ url, kind: "discovered-page" }));
        const extraPass = await runWithConcurrency(extraPlan, PER_PROVIDER_CONCURRENCY, (entry) =>
          fetchOneWithCache(entry, { cache, forceRefresh, ttlHours, fetchCtx }),
        );
        for (const r of extraPass) {
          if (r.hit) cacheReport.hits++;
          if (r.miss) cacheReport.misses++;
          collected.push(r.source);
          if (r.offerSignals?.length) offerSignals.push(...r.offerSignals);
        }
      }
    }

    // Auto-mode gateway rescue only if free bundle is completely empty and caller permits rescue.
    const okSources = collected.filter((s) => s.status === "ok" && s.text);
    if (okSources.length === 0 && allowGatewayRescue && mode === "auto" && plan[0] && opts.allowGatewayRescue !== false) {
      const rescued = await fetchOneWithCache(plan[0], {
        cache,
        forceRefresh: true,
        ttlHours,
        fetchCtx: { ...fetchCtx, allowGatewayRescue: true },
      });
      if (rescued.source?.status === "ok" && rescued.source.text) {
        collected.push(rescued.source);
      }
    }

    const usableSources = collected.filter((s) => s.status === "ok" && s.text);
    const { selectedChunks, combinedText } = selectChunks(usableSources, maxChars);
    const quotes = extractQuotes(selectedChunks);
    const facts = extractFacts(selectedChunks, candidate?.catalogProfile || null, offerSignals);
    const sourceSignals = usableSources.map((s) => detectBillingSignal(s.text).signal);
    const conflicts = detectConflicts(facts, candidate?.catalogProfile || null, sourceSignals);

    const hasPricingContent = facts.pricingSignals.length > 0 || selectedChunks.some((c) => c.containsTable);
    const hasBillingStatement = Boolean(facts.billingStatement);
    const hasNoCardStatement = Boolean(facts.noCardStatement);
    const sourceCount = usableSources.length;
    const decisive = hasBillingStatement || hasNoCardStatement || hasPricingContent;

    const completeness = {
      hasPricingContent,
      hasBillingStatement,
      hasNoCardStatement,
      sourceCount,
      decisive,
      ...(!sourceCount
        ? { reason: plan.length ? "all-sources-failed" : "no-evidence" }
        : !decisive
          ? { reason: "thin-content" }
          : {}),
    };

    return {
      providerId: candidate?.id || "",
      collectedAt,
      mode,
      sources: collected,
      chunks: selectedChunks,
      combinedText,
      quotes,
      facts,
      conflicts,
      completeness,
      cache: cacheReport,
    };
  } catch (err) {
    return {
      providerId: candidate?.id || "",
      collectedAt,
      mode,
      sources: [],
      chunks: [],
      combinedText: "",
      quotes: [],
      facts: {
        cardRequiredForApi: null,
        cardRequiredForPlayground: null,
        trialRequiresCard: null,
        noCardStatement: null,
        billingStatement: null,
        pricingSignals: [],
      },
      conflicts: [],
      completeness: {
        hasPricingContent: false,
        hasBillingStatement: false,
        hasNoCardStatement: false,
        sourceCount: 0,
        decisive: false,
        reason: "collector-error",
      },
      cache: cacheReport,
      error: redactSecrets(err?.message || "collector error").slice(0, 300),
    };
  }
}
