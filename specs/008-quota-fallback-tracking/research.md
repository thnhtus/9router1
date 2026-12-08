# Research: Decisions R1..R8 (Phase 0)

This file records the live reasoning behind every design choice in this feature. It is the primary source
for the Advisor’s review and for the Advisor Adaptor model. Each decision includes a short description,
the key constraint(s) that forced it, and the trace from spec clauses.

## Decision R1: Layered lane ordering (no upstream)

**Spec clause**: FR-003, FR-012, FR-019, FR-020  
**Problem**: Adding 3 new quota lanes each touching an upstream request would inflate the open-sse budget
and break the "zero extra requests" requirement.  
**Resolution**: All three lanes read **already-produced** data that is present on the connection or in
memory:
- Wall: `lastError`, `rateLimitedUntil` — written by `markAccountUnavailable` on auth.js
- Header: already forwarded by the upstream adapter (groq/gemini/openai) into the SSE response headers
- Budget: `usageHistory` rows already contain `connectionId`, `promptTokens`, `completionTokens`, `cost`
  since the budget period started. No new request needed.
**Chosen**: Order them as a *layer stack* (wall first → header → budget → unavailable). The first lane
with data becomes `source`; all lanes that have data are emitted inside `fallback`. A stale or empty
lane simply has no entry, never causes an error.

## Decision R2: Wall parsing lives in `open-sse/` (engine‑only)

**Spec clause**: Constitution I (provider‑agnostic engine)  
**Problem**: The wall message originates from `markAccountUnavailable` in `open-sse/services/auth.js`.
If we pull that logic into the app (`src/sse/`), the engine would import from the app — forbidden.  
**Resolution**: New module `open-sse/services/quota/wall.js` is a **pure** function:
  - Input: the raw string `connection.lastError`, plus optional `now`, `errorCode`, `lastErrorAt`,
    `modelLock_*` values (all already on the row).
  - Output: `{kind, allowance, resetAtMs, resetText}` — never touches a DB, never calls another
    service, never imports from `src/`. Reuses `noticeResetMs()` from
    `open-sse/services/responseNormalize.js` (which handles both ISO 8601 and "resets at HH:MM UTC"
    formats) and adds three patterns specific to quota walls:
  - `"Retry after N seconds"` 
  - `"next rolling 7-day period starts on DD Mon YYYY at HH:MM UTC"`
  - `"daily free allocation of N tokens / daily limit of N <scope>" / "free limit of N tokens"`
**Rejected**: putting the parser in `src/sse/services/` — it would duplicate the notice grammar and
drift from what `markAccountUnavailable` already persisted.

## Decision R3: Budget stored in `providerSpecificData.budget` (no migration)

**Spec clause**: Constitution IV (config‑driven, never hardcoded); FR-018 (no new tables)  
**Problem**: A per-connection token budget must survive driver migrations and Docker upgrades. A new
SQLite column or table requires a migration for every driver (sqlite, node:sqlite, better-sqlite3,
sql.js) and a schema sync.  
**Resolution**: Store the budget as a JSON blob under the existing `providerSpecificData` key:
  - `budget: {tokens: {used, total, period}, cost: {used, total, period}, resetsAt: ISOString}`
  - The blob already round-trips through `PUT /api/providers/[id]` (`shouldMergeProviderSpecificData`
    in `src/sse/services/providers/client.js` merges the whole incoming object).
  - Validation lives in `src/shared/utils/connectionBudget.js` (pure functions, no DB).
  - The `quotaBudget` value appears only in the `fallback` block of the quota response; it never
    leaks into the primary `account-quota` envelope because `account-quota` is selected first.
**Rejected**: a new `connectionBudgets` table — eliminates zero migration cost and keeps the
feature fully backwards-compatible.

## Decision R4: Budget enforcement at connection‑selection (auth‑filter)

**Spec clause**: FR-013 (budget-exhausted must be refused with a clear message), FR-014 (next reset)  
**Problem**: A 402 "insufficient quota" must be emitted from the SSE request path, not added as a
separate middleware layer that the operator might forget to attach.  
**Resolution**: New module `src/sse/services/connectionBudget.js` that reads `usageHistory` aggregate
per connectionId (cached 5 s) and exports two functions:
  - `filterOverBudget(connections)` — returns the subset of connections that are within budget, or
    the empty array if all are exhausted. Fail-open: if the DB query fails, return all connections
    (same pattern as `isModelLockActive` in auth.js).
  - `describeExhausted()` — returns a human-readable badge (`"budget exhausted, resets …"`).
  Called from `src/sse/services/auth.js` `getProviderCredentials` (new predicate after the model‑lock
  check). If every connection is over budget, the returned credentials have `budgetExhausted: true`,
  and chat.js renders a 402 with that badge. The 402 message reads: `"Budget exceeded. Reset at …"`
**Rejected**: adding a 402 gate in the route (`/api/usage/[id]`) — that would duplicate enforcement
and the operator could forget to add it.

## Decision R5: Header lane is opportunistic (no per-provider flag required)

**Spec clause**: FR-023 (source‑specific header display), FR-024 (age of observation)  
**Problem**: Adding `features.usageRateLimit` to every provider that emits headers would require editing
100+ registry files and regenerating `index.js`. The registry migration script (`scripts/migrate-registry.mjs`)
preserves `features`, so an edit is possible, but it requires accurate knowledge of which gateways
actually forward `x-ratelimit-*` headers.  
**Resolution**: The header lane is **opportunistic**:
  - `recordRateLimitHeaders(connectionId, headers)` is called from `open-sse/handlers/chatCore.js`
    after every upstream response (both success and error) — wrapped in try/catch, no await.
  - The RAM cache `open-sse/services/usage/rateLimitHeaderCache.js` stores the latest snapshot keyed
    by connectionId, with a 10‑minute TTL and a max of 1000 entries (same as the existing rate‑limit
    header infrastructure already in the codebase).
  - The quota route reads the cached snapshot *if present* — regardless of whether the provider
    declared `features.usageRateLimit`. When present, the lane appears as `source:"rate-limit-header"`
    with `ageMs`, `quotas` derived from the header values, and `observedAt`.
  - A small whitelist (`features.usageRateLimit: true`) may be added later for providers whose
    headers we've positively verified; that step is tracked as a follow‑on after v1.
**Rejected**: make the header lane gated behind a per-provider flag — would delay v1 delivery and
doesn't add functional value for the 29 providers that already have an account‑quota read.

## Decision R6: Source vocabulary grows without breaking resolveQuotaSource

**Spec clause**: SC-007 (byte‑identical 29), FR-032 (backwards compatible), resolveQuotaSource()
  contract  
**Problem**: Adding `quota-wall` and `local-budget` to the `source` field would break the matrix test
that asserts every active provider resolves to one of the 3 `QUOTA_SOURCE` values.  
**Resolution**: 
  - Keep `QUOTA_SOURCE` (3 values) **exactly unchanged** — it is the *capability* vocabulary used by
    `resolveQuotaSource()` in `open-sse/services/quotaSources.js`. The matrix test builds its set from
    `Object.values(QUOTA_SOURCE)` and asserts every provider resolves to exactly one of them — this stays
    true.
  - Add a separate response‑level `source` vocabulary: `account-quota | rate-limit-header | quota-wall |
    local-budget | unavailable`. 
  - All code that builds or reads the envelope respects this split: `resolveQuotaSource` uses
    `QUOTA_SOURCE` only; the quota page code reads `source` from the full envelope and maps it to a
    badge via `originLabel(source)` in `ProviderLimits/utils.js`.
**Rejected**: adding values to `QUOTA_SOURCE` — would require a full matrix test rewrite and could
introduce regression in any provider that currently resolves to the "wrong" source.

## Decision R7: UI falls back to `fallback` block only when primary is absent

**Spec clause**: FR-031 (badge precedence), FR-030 (never bare unavailable when data exists)  
**Problem**: Adding a new `fallback` block would either break SC-007 byte‑identical payloads if it's
always present, or leave operators unsure when the fallback is visible.  
**Resolution**: 
  - The `fallback` block is **always present in the envelope** but its contents are omitted from the
    rendered row whenever it would be empty (all three lanes empty).
  - The `QuotaTable` row renders `quota.message` when `supported === false` and there is no `fallback`.
    When `supported === true` (because at least one lane has data) the message is suppressed and the
    parsed quota rows from the active lane are shown instead.
  - `parseQuotaData` (already in `ProviderLimits/utils.js`) now takes the full envelope and:
    1. extracts the primary lane's numbers into a normalized `quotas` array (as today).
    2. appends any additional quota rows from the lane that supplied `source` into a second column.
    3. annotates the badge with the origin name (`wall`, `header`, `budget`).
  - The fallback block lives on the envelope for inspection (e.g. a "details" modal or the
    provider‑detail page) but does not change the primary table rendering unless the operator opts in.
**Rejected**: always showing the `fallback` block in the table cell — that would modify the primary
cell shape and break SC-007.

## Decision R8: Spec‑consistency edits recorded

Two spec statements were tightened because they were mutually unsatisfiable as originally written:

- **FR-032 / SC-007** re‑scoped from "existing payload fields byte‑identical" to "every existing field
  (`plan`, `quotas`, `message`, `supported`, `source`, `errorCode`, `updatedAt`) keeps its exact value
  and shape; only a new optional `fallback` block may be added, and it is omitted whenever empty."
- **FR-030** re‑scoped from "no connection may render a bare unavailable when a channel has data" to
  "the rendered row must show the fallback reading; the envelope keeps `supported` semantics so contract
  rule 2 (`reason` present ⇔ `supported === false`) is not broken."

**Both edits are recorded in `plan.md` and applied to `spec.md`. No other spec clauses were altered.
