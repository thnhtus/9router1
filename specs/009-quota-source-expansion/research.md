# Research: Quota Source Expansion (009)

**Date**: 2026-12-08 | **Branch**: `009-quota-source-expansion`

This document resolves the unknowns that the spec and plan depend on. Every decision cites a file
path (or the spec clarification) and a rejected alternative.

## R1 — Which two "unsupported" providers can ship an account-quota handler now?

**Decision**: `deepinfra` and `siliconflow`. Only these two have (a) a documented, account-scoped
quota/balance endpoint and (b) a value-bearing response that maps onto the existing quota envelope
without inventing a unit.

**Evidence**:

| Provider | Endpoint(s) verified in code | Response fields (code) | Verdict |
|---|---|---|---|
| `deepinfra` | `GET https://api.deepinfra.com/v1/me` (Bearer) + `GET https://api.deepinfra.com/payment/usage` (`x-deepinfra-source:model-embed`) — `open-sse/services/usage/deepinfra.js:4-35` | `inference_token_count` (cents), `display_name`/`name` | **Ship now** (clear balance/usage; maps to a currency-style quota block) |
| `siliconflow` | `GET https://api.siliconflow.cn/v1/user/info` (Bearer) — `open-sse/services/usage/siliconflow.js:3-10` | `data.totalBalance`, `data.balance`, `data.chargeBalance` | **Ship now** (explicit balance; maps to a currency-style quota block) |
| `alibaba` | — | no handler, no endpoint in repo; DashScope quota is model-specific and not a single account balance | **Keep unavailable** |
| `deepseek` | `GET https://api.deepseek.com/user/balance` — `open-sse/services/usage/deepseek.js:3-8` | already wired (`features.usage` true) | already supported |
| `fireworks` | no handler found | pricing/rate pages exist but no account-balance endpoint wired; account API needs key mgmt scope | **Keep unavailable / future admin lane candidate** |
| `aihubmix` | `GET https://aihubmix.com/dashboard/billing/remain` exists but handler reads body text ad hoc — `usage/aihubmix.js` | currently wired as apikey path; better modeled as the admin/management lane in this feature | **Cover via admin lane (US2)** |

**Alternatives rejected**:
- Add handlers for every provider that *mentions* "usage" in marketing copy — rejected because spec
  FR-002 requires a documented account-level endpoint *and* a value-bearing response; guessing an
  endpoint would violate constitution V (no evidence) and III (would fail noisily).
- Read `deepinfra` session-web route `/api/payment/stripe/portal`-style pages — rejected by spec 006
  Q1 (no scraping) and by the fact a documented API already exists.

## R2 — How to wire the two new handlers without touching a hardcoded list

**Decision**: declare capability in the **source** registry file only, then regenerate nothing (the
index is hand-maintained today in this repo) — add to each of
`open-sse/providers/registry/deepinfra.js` and `open-sse/providers/registry/siliconflow.js`:

```js
features: { ..., usage: true, usageApikey: true },
transport: { ..., usage: "https://..." },            // canonical endpoint
```

This makes `USAGE_SUPPORTED_PROVIDERS` and `USAGE_APIKEY_PROVIDERS` in
`src/shared/constants/providers.js:169-175` pick them up automatically (both are
`Object.entries(PROVIDERS).filter(([, p]) => p.features?.usage[Apikey])`). The route's existing
eligibility gate at `src/app/api/usage/[connectionId]/route.js:50-67` therefore admits them with no
new condition.

The handler is dispatched by extending the existing `switch (provider)` in the same route (the route
is app-side plumbing, not the engine — the handler function itself lives in `open-sse/services/usage/`).

**Alternatives rejected**:
- Add `"deepinfra"` to a hardcoded `if` list in the route — rejected (constitution IV). The derived
  list is the single source of truth and is already there.
- Create a dynamic handler registry — rejected (YAGNI for +2 providers; the existing switch is the
  established pattern used by every other provider).

## R3 — Where the "admin key" credential lives and how it is kept safe

**Decision**: store as `providerSpecificData.quotaAdminKey` (and, only for providers that need it,
`quotaAdminOrgId` / `quotaAdminTeamId`) — the same JSON blob that already carries
`openaiOrganization`, `kiroAuthMethod`, `githubCopilotPlan`, etc. and is already sanitized on PUT by
`SAFE_PSD_FIELDS` in `src/app/api/providers/[id]/route.js`.

Changes required:
- add the three field names to `SAFE_PSD_FIELDS` and to a small pure validator
  `src/shared/utils/quotaAdminCredential.js` (per-provider "which of these are accepted/required").
- `sanitizeProviderConnection()` (`src/shared/utils/providerLimitStatus.js:108-116`) must
  **strip** `quotaAdminKey` (and never return it) — it must only surface a boolean
  `hasQuotaAdminKey` / `quotaAdminConfigured`. The raw value is write-only from the client's POV.
- log/error redaction: never interpolate the value; error envelopes carry `errorCode` + a fixed
  `reason`, never the upstream body when the body might echo credentials.

**Alternatives rejected**:
- Reuse the normal `apiKey` field — rejected because the admin/management key is a *different*
  secret with different scope; overwriting `apiKey` would break chat routing. Spec FR-004 is explicit.
- A new DB column — rejected (R1 in plan Complexity Tracking): migration across 4 drivers for one
  optional string, and the PSD blob already exists for exactly this shape.
- Store in browser localStorage — rejected (secrets must not leak to the client; also the server
  does the quota read).

## R4 — Which providers get the privileged/admin lane

**Decision** (spec assumption + registry reality): `openai`, `anthropic`, `xai`, `aihubmix`.

| Provider | Admin surface | Key shape | Org/Team id? |
|---|---|---|---|
| `openai` | organization usage/costs/billing endpoints | admin-scoped API key (different from project inference key) | `quotaAdminOrgId` optional (header / path scope) |
| `anthropic` | organization usage/report endpoints | admin API key | none |
| `xai` | team management/billing endpoints | management key | `quotaAdminTeamId` required |
| `aihubmix` | dashboard billing remain | key with dashboard scope | none |

Each gets `features.usageAdminKey: true` in its registry source file (the flag name already exists on
`deepinfra` and is already read by `resolveUnsupportedReason()` at `quotaSources.js:91-93` — this
feature promotes it from "label only" to "real lane").

The route dispatches `provider === "openai" | "anthropic" | "xai" | "aihubmix"` to
`open-sse/services/usage/adminKey.js` which picks the per-provider URL/headers. A missing key yields
`{ source:"unavailable", reasonCategory:"admin_required", reason:"Admin API key required to read quota." }`
without any upstream call (FR-008).

**Alternatives rejected**:
- Enable admin lane for every provider that might someday have one — rejected; only the four with a
  verified endpoint + a known key shape are declared. Others keep `no_public_endpoint`.
- A single generic "admin key" that works everywhere — rejected; endpoints and header names differ.

## R5 — Reason category model (machine-readable, one place)

**Decision**: add `reasonCategory` to the envelope with the closed set:

`resolved | auth_failed | endpoint_unreachable | admin_required | no_public_endpoint | web_only`.

Derivation (pure function `reasonCategoryFor({ supported, errorCode, reason })` in
`open-sse/services/quotaSources.js`, used by `normalizeQuotaEnvelope` and by the route):

- `supported === true` → `resolved`
- `errorCode === "TOKEN_EXPIRED"` or message matches invalid/expired/revoked/401/403 auth wording → `auth_failed`
- `errorCode === "NETWORK_ERROR"` / `TIMEOUT` / 5xx / ECONN / ENOTFOUND → `endpoint_unreachable`
- `reason`/capability indicates admin key required (or `features.usageAdminKey` true and no key) → `admin_required`
- capability reason `web_only` → `web_only`
- else → `no_public_endpoint` (the honest default; keeps the current generic sentence)

The `errorCode` field stays (`TOKEN_EXPIRED` / `NETWORK_ERROR`) so existing clients are unaffected;
`reasonCategory` is additive and is the value the dashboard branches on (FR-006, SC-3).

**Alternatives rejected**:
- Overload `source` with the new meanings — rejected because `source` is already a contract
  (`account-quota` / `usage-endpoint` / `unavailable` / `request-headers`) consumed by existing code.
- Derive the category only in the UI from the English string — rejected (brittle, breaks i18n,
  violates "machine-readable" in FR-006/SC-3).

## R6 — Zero-safe "is there any reading?" check

**Decision**: in `normalizeQuotaEnvelope` (`open-sse/services/quota/normalize.js:152-160`) replace
the truthy check:

```js
// before: drops legitimate zero balances
const hasUsage = !!(usage?.usedPercent || usage?.used || usage?.remaining || ...)

// after: a reading exists when the value is a finite number (including 0) or a non-empty reset string
const hasUsage = [usage?.usedPercent, usage?.used, usage?.remaining, usage?.total, usage?.limit]
  .some((v) => Number.isFinite(Number(v))) || (usage?.resetAt != null && String(usage.resetAt) !== "");
```

This is required for the new balance handlers (a $0.00 balance or 0% used is a real reading, not
"unavailable") and is a correctness fix independent of the new providers. The "unlimited" case is
represented by `total == null && limit == null` with a present `remaining`/`balance` number — still
detected as "has usage" by the finite-number check.

**Alternatives rejected**:
- Keep truthy check and force handlers to emit `used: 0.0001` — rejected (fabricates data, violates V).
- Add a parallel `hasData: true` flag per handler — rejected (leaks the fix into every handler;
  the envelope normalizer is the single choke point).

## R7 — Stale-cache design (FR-007)

**Decision**: a tiny RAM module `src/sse/services/quotaSnapshotCache.js` mirroring the shape of
`codexInstructionCache.js` (Map, TTL, max-size eviction) but keyed by `connectionId` and storing the
*last successful* normalized envelope fragment `{ quotas, planName, updatedAt }`.

- On a **successful** read: write the snapshot.
- On a **failed** live read (`errorCode` set): read the snapshot; if present and not older than the
  stale ceiling (re-use the 15-min TTL, same as `usageCache` in the route), return the envelope with
  `supported: true` (the source *is* supported; the latest read failed), `stale: true`,
  `staleSince: <snapshot.updatedAt>`, `reasonCategory: <the failure category>`, `reason: <failure
  reason>`, and the cached `quotas`/`planName`. If no snapshot exists, return the failure envelope
  as today (no fake numbers).
- Never written to DB; never survives a process restart.

**Alternatives rejected**:
- Persist to `providerConnections.rateLimitedUntil` / a new column — rejected (mixes quota cache
  with rate-limit state; needs migration; risks serving a days-old number as "recent").
- Reuse the route's in-memory `usageCache` — rejected because that cache holds the *whole response
  including the failure* for 60 s; it cannot distinguish "cached failure" from "last good value".
  A separate "last good" slot is needed.

## R8 — Coverage summary (FR-009, SC-5)

**Decision**: one read-only route `GET /api/usage/coverage` that:

1. reads active connections (`listProviderConnections({ isActive: true })`);
2. for each, computes the category using the same pure logic as the row
   (`reasonCategoryFor` + `resolveUnsupportedReason` + the `USAGE_*_PROVIDERS`/admin-key presence
   check) — **no upstream call, no DB write**;
3. groups by `reasonCategory` and also by `provider`;
4. returns `{ totals: { resolved, auth_failed, endpoint_unreachable, admin_required, no_public_endpoint, web_only }, byProvider: { [id]: { total, byCategory: {...} } } }`.

The dashboard renders a small `CoverageSummary` strip above the provider cards, consuming this
payload. Because the strip and the rows both call the same resolver, SC-5 ("counts reconcile with the
rows") holds by construction; the unit test asserts the reconciliation on a fixture.

**Alternatives rejected**:
- Compute counts client-side by iterating the already-fetched per-connection rows — possible, but
  the page currently fetches usage lazily per expanded card; a server-side grouping gives the summary
  on first paint without N usage requests. Keep the route cheap (pure grouping) so it costs nothing.
- Add counts to `/api/providers` — rejected (bloats an unrelated hot payload).

## R9 — Registry flag: reuse `usageAdminKey`, do not invent a new name

**Decision**: reuse the existing `features.usageAdminKey` boolean. It is already declared in
`deepinfra.js` and already consumed by `resolveUnsupportedReason()` (`quotaSources.js:91-93`).
Promoting it to a real lane means: (1) add it to the four target provider source files, (2) teach the
route to branch on it, (3) keep `resolveUnsupportedReason()` in sync so its answer matches the route.

`transport.usageAdmin` (URL) is added per provider that needs a distinct admin endpoint; when absent
the handler falls back to the documented default for that provider.

**Alternatives rejected**:
- New flag name `usagePrivileged` — rejected (duplicates an existing flag and forces a second code
  path in `resolveUnsupportedReason()` for the same meaning).
- Overload `usageApikey` — rejected (it means "the normal inference key works for the usage
  endpoint", which is false for OpenAI/Anthropic admin billing). 
