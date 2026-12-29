# Implementation Plan: Prompt Cache Accounting

**Branch**: `045-prompt-cache-accounting` · **Date**: 2026-12-28 · **Spec**: [spec.md](./spec.md)

## Summary

Make prompt-cache usage first-class in 9router: correct per-leg cost accounting (cached / cache-write / fresh input, no double counting) with net savings and window-level unamortized flag; dashboard savings + hit-rate warning (per-provider + global, display-only); session affinity so retries/reconnects re-pin the same upstream target; marker-budget overflow diagnostics without ever mutating client markers. Gateway-side marker placement is already implemented (cacheAnchor concern + capabilities registry) — this feature is accounting, affinity, and observability on top of it.

## Technical Context

**Language/Version**: JavaScript (Node.js ESM) — backend/engine in `open-sse/`, `src/`; UI + API routes in Next.js (`src/app/`, `src/components/`, `src/lib/`)

**Primary Dependencies**: existing only — Next.js, existing usage repo/DB layer, existing i18n/UI components. No new dependency.

**Storage**: existing usage rows (`tokens.cached_tokens` / `cache_read_input_tokens` / `cache_creation_input_tokens`) + daily rollups in `usageRepo.js`. No migration. In-memory TTL map for session affinity (same lifecycle as combo sticky state). Diagnostic events through existing request-log channel.

**Testing**: existing repo test setup (Node test runner / existing suite; verify exact script in `package.json` at implementation time).

**Target Platform**: local/self-hosted Node server (Next.js app) + dashboard UI.

**Project Type**: web application (gateway engine + Next.js dashboard/API).

**Performance Goals**: cache accounting must not add measurable latency to the request path (pure arithmetic on already-collected usage; diagnostics fire-and-forget). Stats endpoint reads stay within existing query budget (window aggregation only).

**Constraints**: fail-open everywhere (missing prices/fields never throw, never fail requests); no client payload mutation for markers (Q1=A); no new DB migration in v1; display-only warnings (no notifications).

**Scale/Scope**: 4 user stories; touches `open-sse/translator/concerns/usage.js` (+ pricing/capabilities read), `open-sse/services/auth.js` (affinity), `src/lib/db/repos/usageRepo.js` (derived stats), dashboard cache cards + diagnostics view, usage stats API response.

## Constitution Check

| Gate | Status | Notes |
|---|---|---|
| I. Provider-Agnostic Engine | PASS | Cost/savings/warning logic keyed on generic usage fields + pricing table, not provider branches; affinity keyed generically; marker diagnostics driven by capability registry `markerLimit`. |
| II. Format Fidelity Through Translators | PASS | No payload rewrite for markers (Q1=A); usage extraction continues through translator concerns. |
| III. Fail-Open, Degrade Gracefully | PASS | All new read paths default missing data to 0; diagnostics never fail requests; affinity loss on restart acceptable. |
| IV. Config-Driven, Never Hardcoded | PASS | Threshold (10%/24h default) + TTLs from existing settings surface; pricing from existing pricing table with input-rate fallback. |
| V. Evidence-Verified Change | PASS | Each story has runnable validation scenarios in quickstart.md + contract invariants; implementation must run existing suite. |

No violations. Post-design re-check: unchanged — no design decision introduces provider-specific branches, payload mutation, hardcoded constants, or throwing read paths.

## Project Structure

### Documentation (this feature)

```text
specs/045-prompt-cache-accounting/
├── plan.md
├── research.md
├── data-model.md
├── quickstart.md
├── contracts/cache-accounting-api.md
├── checklists/requirements.md
└── spec.md
```

### Source Code (repository root)

```text
open-sse/
├── translator/concerns/usage.js        # norm/exclusive↔inclusive handling
├── providers/pricing.js                # existing cached/write rates
├── providers/capabilities.js           # markerLimit, cache support
├── translator/concerns/cacheAnchor.js  # overflow → diagnostic instead of silent mutate
└── services/auth.js                    # session-affinity pinning + fallback diagnostic

src/
├── lib/db/repos/usageRepo.js           # savings net, unamortized, hitRate, pricingFallback
├── app/api/...usage.../route.js        # extended stats response fields
└── components/...Cache cards...        # savings, hit rate, warning, diagnostics view
```

Test files per existing repo convention at implementation time; no contracts/interfaces beyond the four documented in `contracts/cache-accounting-api.md`.

## Design Summary (Phase 0/1 outputs)

- **research.md**: 7 resolved decisions — marker overflow (no mutation), session affinity (keep key on miss), unamortized (cumulative net in window ≤ 0), warning direction (per-provider + global, display-only), diagnostics plumbing (request-log channel), affinity store (in-memory TTL), pricing fallback (flag on estimated).
- **data-model.md**: derived view models only; no schema migration; formulas and edge rules (exclusive/inclusive normalization, zero-sum, legacy rows).
- **contracts/cache-accounting-api.md**: usage-stats response additions + invariants, affinity header behavior contract, diagnostic event shape, dashboard contract.
- **quickstart.md**: runnable scenarios per user story + global assertions.
