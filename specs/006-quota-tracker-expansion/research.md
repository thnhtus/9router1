# Research Report — Quota Tracker Expansion (Phase 0)

**Date**: 2026-12-07 | **Scope**: expand quota coverage to all 130 active providers

## Findings

1. **Current coverage (real, verified in repo)**
   - Registry flags → `src/shared/constants/providers.js` derives:
     - `USAGE_SUPPORTED_PROVIDERS` = providers with `features.usage === true` (29 entries).
     - `USAGE_APIKEY_PROVIDERS` = subset with `features.usageApikey === true` (subset of above).
   - `GET /api/providers/client` gate: `isUsageEligible(connection)` = `provider in USAGE_SUPPORTED && (oauth || apikey)` → **this gate is the hard coverage boundary**: a provider without a `usage` flag never appears on quota page at all, even if an account/connection exists.

2. **Existing quota pipeline**
   - Engine: `open-sse/services/usage/index.js` (`getUsageForProvider(connection, proxyOptions, options)`), `open-sse/services/usage/*` handlers (21 files) return shape `{ plan?, quotas: { [name]: {...}, ... }, message? }`.
   - API: `src/app/api/usage/[connectionId]/route.js` → returns raw handler output; 401 if refresh fails; 500 on throw; **no unsupported/unknown-provider envelope today**.
   - UI: `src/app/(dashboard)/dashboard/usage/.../ProviderLimits/*` — reads quota via `getUsageForConnection`, caches in localStorage (`quotaCacheData`), renders progress bars, filters by `QUOTA_FILTER` etc.

3. **Missing 101 = source-category breakdown** (`docs/quota-tracker-active-inventory.json`, 130 active):
   - apikey gateways: mostly **rate-limit-header-only** (no per-key quota endpoint).
   - freeTier: few with real balance endpoints.
   - oauth: small set already supported or near.
   - webCookie (deepseek-web, perplexity-web, chatgpt-web, gemini-web, …): **no scraping plan** → must map to `unavailable` with explicit reason (per user constraint: no fake numbers, no web scraping).

4. **Rate-limit headers**: only partial plumbing exists — `open-sse/utils/upstreamHeaders.js` forwards `retry-after`/`x-should-retry`/anthropic-ratelimit-* to client response. No per-connection "latest headers" store. New bounded in-memory cache needed (open-sse independent).

5. **Contract reality (corrections)**: clarification/Q4 assumed `GET /api/usage/quota`; actual contract is `GET /api/usage/[connectionId]` + `GET /api/providers/client`. Plan corrects this.

## Gaps vs Spec SC-001

| SC | Gap | Resolution |
|----|-----|------------|
| SC-001 (130 status) | Gate hides unsupported providers before handler runs | Add `usageSource`-aware eligibility + coverage endpoint |
| SC-002 (additive contract) | No unsupported envelope today | `normalizeUsage` envelope with `supported/source/reason/errorCode/updatedAt`; keep `quotas` object |
| SC-003 (rate-limit source) | No per-connection header cache | `open-sse/utils/rateLimitHeaderCache` + registry flag `features.usageRateLimit` |
| SC-004 (no fake numbers) | Inventory may imply numbers exist | Source matrix: every entry must resolve to exactly one source |

## Risks / Decisions

- **Risk**: widening `isUsageEligible` could suddenly surface connections for providers the UI hasn't validated. Mitigate via registry-driven flags + unit test matrix (provider → source).
- **Risk**: rate-limit-header cache staleness. Mitigate: TTL 10 min, max entries 1000, evict-oldest, no upcalls.
- **Decision**: do NOT implement admin/organization-key based quota (Q1) — keeps scope honest and credentials out of scope.

## Open Questions (resolved in clarifications)

- Q1: live-handler scope → **Recommended A adopted** (documented public endpoint + stored-credential only; admin-key/scraper → unavailable).
- Q2: rate-limit-header source label → **Recommended B adopted** (source label `rate-limit-header`).
- Q3: storage → **Resolved**: no server quota table; client cache + in-memory header cache.
- Q4: contract → **Resolved**: keep actual endpoints, additive fields.
- Q5: evidence → **Resolved**: two-way automated check (inventory↔response) + live smoke on 20128.
