# Research: Universal Prompt Cache Orchestration

**Feature**: 038-universal-prompt-cache  
**Date**: 2026-12-18  
**Status**: Complete — all NEEDS CLARIFICATION resolved

---

## 1. Strategy Selection Algorithm

### Decision
**Algorithm**: Capability-driven precedence chain implemented in `open-sse/services/universalPromptCache.js:selectStrategy()`.

1. **Native** — If `providerCapability.support === "yes"` AND `mode !== "none"` → use native (Anthropic marker, OpenAI auto, Gemini implicit, OpenRouter passthrough).
2. **Exact** — Else if request is deterministic, non-streaming, no tool calls, and scope allows → use exact response cache.
3. **Prefix** — Else if multi-turn conversation with stable `systemHash` + `toolsHash` + prefix matches ≥ N messages → use prefix cache (exact cache keyed by `conversationPrefixHash`).
4. **Semantic** — Else if `semanticEnabled === true` AND `isSemanticEligible()` → use semantic similarity (opt-in, default OFF for coding).
5. **None** — Fallback: no caching.

### Rationale
- Matches existing `resolvePromptCachePolicy()` precedence (per-provider override > global > default) and extends it with exact/prefix/semantic fallback.
- Single point of truth: `PROVIDER_CACHE` registry in `providers/index.js` drives all decisions — no per-provider code paths.
- Constitution: Provider-agnostic engine (I), Config-driven (IV), Fail-open (III).

### Alternatives Considered
- **Hardcoded per-provider if/else** — Violates Constitution I and IV; rejected.
- **Plugin registry for strategies** — Over-engineering for 4 strategies; single function with clear precedence is simpler.
- **ML-based selector** — Unnecessary; provider capability is static metadata.

---

## 2. Composite Fingerprint Computation

### Decision
**Components** (6 named, independently matchable):
```
key = {
  provider: string,
  model: string,
  tenantId: string,
  systemHash: "sha256(" + systemPrompt + ")",
  toolsHash: "sha256(" + JSON.stringify(tools) + ")",
  conversationPrefixHash: "sha256(" + JSON.stringify(messages.slice(0, prefixLen)) + ")"
}
```
**Performance**: `crypto.createHash("sha256").update(...).digest("hex")` on typical payloads:
- systemPrompt: ~2–8 KB → ~0.05 ms
- tools: ~1–5 KB → ~0.03 ms
- conversationPrefix (first 10 messages): ~5–20 KB → ~0.1 ms
**Total**: ≤ 0.5 ms per request (well under 50 ms p99 budget).

### Rationale
- Aligns with existing `buildResponseCacheKey()` + `systemHash` in `responseCache.js`.
- `systemHash` already computed; adding `toolsHash` + `conversationPrefixHash` is incremental.
- Versioned key envelope (`KEY_ENVELOPE_VERSION = 2`) isolates old L2 entries.

### Alternatives Considered
- **Single full-request hash** — Prevents prefix reuse; rejected (SC-003 requires component-level invalidation).
- **Minimal flat hash (provider+model+tenant+system)** — Loses tool/prefix granularity; rejected.

---

## 3. Cache Key Envelope Migration

### Decision
**Versioned envelope**: `v2:scope:provider:model:tenantId:systemHash:toolsHash:conversationPrefixHash:sourceFormat`  
- Old entries (v1) have different key shape → never matched after upgrade.
- No migration script needed; v1 entries expire naturally (TTL 5 min exact, 1h prefix).
- `KEY_ENVELOPE_VERSION` in `responseCacheConfig.js` bumped to 2.

### Rationale
- Zero-downtime upgrade; old entries simply miss and are recreated.
- `responseCacheRepo.js` L2 queries already filter by `scope`, `provider`, `model`, `systemHash` — new components add `tenantId`, `toolsHash`, `conversationPrefixHash`.

### Alternatives Considered
- **In-place migration** — Requires scanning entire L2; risky for large DBs.
- **Dual-read during transition** — Complexity; v1 TTL is short enough to just let it expire.

---

## 4. Metrics Aggregation Design

### Decision
**New module**: `open-sse/services/cacheMetrics.js`
- In-memory rolling window (1h, 24h, 7d) per `(provider, model, strategy)`.
- Fields: `hitCount`, `missCount`, `tokenSavings`, `costSavings`, `p99LatencyMs`.
- Aggregates from `recordCachedResponse()` (token/cost from `usage` + provider pricing in `providers/pricing.js`).
- Exposed via `GET /api/v1/cache/metrics?groupBy=model|provider&window=1h|24h|7d`.

### Rationale
- Reuses existing `usageDb.js` pricing model (per-provider `inputTokens`, `cachedTokens`, `outputTokens` cost).
- Dashboard `ResponseCacheCard.js` already has `/api/response-cache` stats endpoint — extend it.
- Constitution: Config-driven (IV), Evidence-verified (V).

### Alternatives Considered
- **Push to external TSDB (Prometheus/Influx)** — Adds infra dependency; in-memory + periodic L2 flush is sufficient for operator dashboard.
- **Per-request metrics only** — No aggregation makes dashboard unusable at scale.

---

## 5. Dashboard Data Flow

### Decision
**Trace**: `src/app/api/v1/cache/metrics/route.js` (new) → `cacheMetrics.aggregateMetrics()` → `ResponseCacheCard.js` fetches & displays.
- New API route in `src/app/api/v1/` (Next.js app router, not `open-sse/`).
- Reuses existing `ResponseCacheCard` UI patterns (period selector, auto-refresh, inspector).

### Rationale
- Constitution I: Engine (`open-sse/`) has no Next.js imports; dashboard API lives in `src/app/api/`.
- Minimal UI change: add hit-ratio, token-savings, cost-savings columns per model/provider.

---

## 6. Dependencies Resolved

| Dependency | Resolution |
|------------|------------|
| `better-sqlite3` / `node:sqlite` driver | Already used in `src/lib/db/driver.js`; new L2 query filters add `toolsHash`, `conversationPrefixHash`, `tenantId` to WHERE clauses. |
| Semantic matching | Reuse `matchesSemanticScope()`, `semanticMatchThreshold` from `responseCache.js`; no new logic. |
| Provider capability registry | `getCacheCapability()` already returns `{ support, mode, marker, markerLimit, ttl, usage }` — directly usable. |

---

## 7. Open Questions (None — All Resolved)

All 5 clarifications from spec session applied:
1. Fingerprint: 6-component composite ✓
2. TTL: Tiered (exact 5m, prefix 1h, semantic 10m) + LRU per tier ✓
3. Out of scope: Streaming excluded; explicit Gemini context cache Phase 2+; semantic default OFF ✓
4. Fail-open: Cache backend failure → log warning, proceed without cache ✓
5. Performance: ≤5 ms exact, ≤50 ms fingerprint (p99) ✓