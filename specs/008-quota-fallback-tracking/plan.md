# Implementation Plan: Quota Fallback Tracking

**Branch**: `008-quota-fallback-tracking` | **Date**: 2026-12-07 | **Spec**: [spec.md](./spec.md)

**Input**: Feature specification from `/specs/008-quota-fallback-tracking/spec.md`

## Summary

101 of 130 active providers answer `supported:false` + `"Quota is not available for this provider."`
because they expose no account-quota endpoint. This plan adds three read-only fallback lanes that turn
data the system **already produces** into a real, origin-labelled quota status — with zero extra
upstream requests:

1. **Wall lane (P1)** — parse the block message already persisted on the connection
   (`lastError` / `errorCode` / `lastErrorAt` / `rateLimitedUntil` / `modelLock_*`) into
   `{limitText, resetAt, classification}` and render a "blocked until …" reading.
2. **Local budget lane (P2)** — an operator-declared per-connection token/cost budget with a
   daily/monthly period, measured against `usageHistory` rows that already carry `connectionId`.
3. **Header lane (P3)** — record the `x-ratelimit-*` / `anthropic-ratelimit-*` headers that already
   ride on every upstream response into a TTL cache keyed by `connectionId`, and surface the latest
   snapshot with its age.

Lanes are resolved as a **layer stack**: the live account-quota read stays exactly as it is today and
wins when it yields numbers; the fallback lanes are consulted only when it does not. This keeps the 29
already-supported providers unchanged (FR-032) while giving every other connection a non-blank status.

## Technical Context

**Language/Version**: JavaScript (ESM), Node ≥ 22.5 (constitution: `node:sqlite` fallback chain)

**Primary Dependencies**: none added. Next.js App Router for the route/UI, `open-sse/` engine modules,
the existing DB adapter (`@/lib/db/driver.js`), `better-sqlite3`/`node:sqlite`/`sql.js` fallback chain.

**Storage**: SQLite. No new table and no new column:
- wall inputs already live in `providerConnections.data` (`lastError`, `errorCode`, `lastErrorAt`,
  `rateLimitedUntil`, `modelLock_*`) — written by `markAccountUnavailable` in
  `src/sse/services/auth.js:248`;
- declared budgets live in `providerConnections.data.providerSpecificData.budget` (JSON, already
  round-trips through `PUT /api/providers/[id]`);
- forwarded usage already lives in `usageHistory` (`connectionId`, `promptTokens`,
  `completionTokens`, `cost`, `timestamp`) with an existing index `idx_uh_conn`;
- header snapshots are RAM-only (`open-sse/services/usage/rateLimitHeaderCache.js`, TTL 10 min,
  max 1000 entries) — deliberately not persisted (a stale reading on disk is worse than no reading).

**Testing**: `cd tests && npx vitest run <path>` (constitution V). New unit tests under
`tests/unit/`, live evidence on the already-running instance at `:20128`.

**Target Platform**: same as the app — local dev server / packaged Next.js server; dashboard and
`/v1` API on one origin.

**Project Type**: single Next.js app with an embedded engine (`open-sse/`). Layer boundary is
enforced: `open-sse/` must not import from `src/app/`.

**Performance Goals**: a quota page render for 28 connections issues **0** extra upstream requests
(SC-005) and must not regress current load time by more than 20% (SC-006). Budget checks add at most
one indexed aggregate query per provider per request, cached 5 s.

**Constraints**: fail-open everywhere (constitution III) — an unreadable budget, a malformed wall
message or a missing cache entry must never fail or delay a routed request. No credential value may
appear in any payload, log or prompt. No scraping of web-session dashboards.

**Scale/Scope**: 130 active providers, 28 connections on the operator's instance, ~29 existing usage
handlers, 3 new engine modules + 1 new service + 1 new route + 2 UI surfaces.

## Constitution Check

*GATE: Must pass before Phase 0 research. Re-check after Phase 1 design.*

| Principle | Gate | Verdict |
|---|---|---|
| **I. Provider-Agnostic Engine** | New wall/header logic must live in `open-sse/` with no `src/app/` import; app-side glue stays in `src/sse/` and `src/app/api/` | **PASS** — `open-sse/services/quota/wall.js` (pure parse) and `open-sse/services/usage/rateLimitHeaderCache.js` (exists) import nothing from `src/`. DB-touching glue (`connectionBudget.js`, `connectionQuotaStatus.js`) lives in `src/sse/services/` and `src/lib/db/repos/`. |
| **II. Format Fidelity** | No translator is touched | **PASS** — no `open-sse/translator/*` change. |
| **III. Fail-Open, Degrade Gracefully** | Every new path returns "no reading" on error and never throws into a request | **PASS** — wall parser returns `null`; budget reads are wrapped in try/catch and treated as "no budget"; header recording is fire-and-forget after the response object exists. Enforcement is a *filter*, so a DB failure removes the filter, not the request. |
| **IV. Config-Driven, Never Hardcoded** | No hand-edited generated registry; capability from metadata | **PASS** — no registry file is edited in this feature. The header lane is **opportunistic**: it applies when a snapshot exists for the connection, so it needs no per-provider declaration. `features.usageRateLimit` remains supported as an optional hint (already honoured by `resolveQuotaSource`). |
| **V. Evidence-Verified Change (NON-NEGOTIABLE)** | Named verification commands; live check on `:20128`; baseline respected | **PASS** — see `quickstart.md`; every task phase names its `vitest` path, its `eslint` target and its live endpoint. No new entries in `tests/__baseline__/known-fails.txt`. |
| **Platform & Data** | Import from `@/lib/db/index.js`, per-entity logic in `repos/`, no secrets in logs | **PASS** — the one new query is added to `src/lib/db/repos/usageRepo.js`. Wall text stored today already excludes headers/keys; the parser only reads the persisted string. |

**Post-design re-check (after Phase 1)**: still PASS. The design added no registry edit, no schema
change, no new dependency, and no path that can throw into a request.

### Decisions that adjust spec wording

Two spec statements were tightened during design because they were mutually unsatisfiable as written;
both edits are recorded here and applied to `spec.md`:

- **FR-032 / SC-007** said the 29 supported providers return *byte-identical* payloads. Any additive
  field breaks "byte-identical" literally. Re-scoped to: every existing field (`plan`, `quotas`,
  `message`, `supported`, `source`, `errorCode`, `updatedAt`) keeps its exact value and shape; only a
  new optional `fallback` block may be added, and it is omitted whenever it would be empty.
- **FR-030** said no active connection may render a bare "not available" when a channel has data.
  Clarified to: the *rendered row* must show the fallback reading; the envelope keeps `supported`
  semantics so contract rule 2 (`reason` present ⇔ `supported === false`) is not broken.

## Reading resolution (the core design)

```text
GET /api/usage/[connectionId]
        │
        ├─ 1. account-quota eligible (OAuth, or apikey + USAGE_APIKEY_PROVIDERS)
        │      └─ live read → yields quotas?  ── yes ──►  source:"account-quota"  (+ optional fallback.budget)
        │                                       └─ no ─┐
        └─ 2. wall from stored connection state ───────┤
           3. header snapshot from RAM cache  ────────┤──► first lane with data becomes `source`,
           4. declared budget from usageHistory ──────┤    every lane that has data is also emitted
           5. unavailable + reason          ──────────┘    inside `fallback` for inspection
```

`fallback.primary` names the lane that supplied `source`; precedence for the **badge** is
wall → header → budget (most restrictive first, FR-031). `fallback` is omitted entirely when empty.

Response `source` vocabulary grows to
`account-quota | rate-limit-header | quota-wall | local-budget | unavailable`.
`resolveQuotaSource()` (registry *capability*) keeps returning only the original three values, so the
provider matrix semantics and `tests/unit/quota-source-matrix.test.js` are untouched.

## Project Structure

### Documentation (this feature)

```text
specs/008-quota-fallback-tracking/
├── plan.md              # this file
├── research.md          # Phase 0 — decisions R1..R8
├── data-model.md        # Phase 1 — entities, validation, state transitions
├── quickstart.md        # Phase 1 — runnable validation scenarios
├── contracts/
│   ├── quota-response-v2.md   # additive response contract (+ fallback block)
│   └── connection-budget.md   # budget input + enforcement contract
├── checklists/requirements.md
└── tasks.md             # Phase 2 (/speckit.tasks)
```

### Source Code (repository root)

```text
open-sse/                                    # engine — no src/ imports allowed
├── services/
│   ├── quotaSources.js                      # unchanged (capability resolution)
│   ├── quota/
│   │   ├── normalize.js                     # + READING_ORIGIN, + fallback passthrough
│   │   └── wall.js                          # NEW: parse a persisted wall message (pure)
│   └── usage/
│       ├── rateLimitHeaderCache.js          # exists — gains its first call sites
│       └── index.js / *.js                  # 29 existing handlers — untouched
└── handlers/
    ├── chatCore.js                          # records header snapshot at the response boundary
    └── chatCore/*.js                        # untouched

src/
├── lib/db/repos/
│   └── usageRepo.js                         # + readConnectionUsage(connectionId, since)
├── sse/services/
│   ├── auth.js                              # + budget filter in connection selection (fail-open)
│   └── connectionBudget.js                  # NEW: budget read/validate/enforce, 5s cache
├── shared/
│   ├── constants/connectionBudget.js        # NEW: limits, periods, defaults
│   └── utils/connectionBudget.js            # NEW: pure helpers (validate, periodStart, nextReset)
└── app/
    ├── api/usage/[connectionId]/route.js    # lane stack; wall + header + budget wiring
    ├── api/providers/[id]/route.js          # validate providerSpecificData.budget on PUT
    └── (dashboard)/dashboard/usage/components/ProviderLimits/
        ├── index.js                         # render fallback block; budget editor per row
        └── utils.js                         # map fallback lanes → quota rows

tests/unit/
├── quota-wall-parse.test.js                 # NEW
├── quota-fallback-layering.test.js          # NEW
├── connection-budget.test.js                # NEW
└── rate-limit-header-cache.test.js          # exists — extended for freshness/staleness
```

**Structure Decision**: keeps the existing single-project layout. The only structural change is two
new engine modules in `open-sse/services/quota/` (pure, no DB) plus two new app-side modules
(`src/sse/services/connectionBudget.js`, `src/shared/utils/connectionBudget.js`) so that
DB access and request-time enforcement stay out of the provider-agnostic engine.

## Complexity Tracking

No constitution violations. Three deliberate simplifications are recorded instead:

| Decision | Why | Compliant simpler alternative rejected because |
|---|---|---|
| Wall parse in `open-sse/services/quota/wall.js` instead of `src/sse/services/` | The message is produced by the engine's own normalizer (`summarizeNotice`, `noticeResetMs` in `open-sse/services/responseNormalize.js`) | Putting it app-side would duplicate the reset-instant grammar and drift from what `markAccountUnavailable` persisted |
| Budget stored in `providerSpecificData.budget` instead of a new table/columns | It is a per-connection operator setting, already round-tripping through the existing PUT; zero migration risk on 4 DB drivers | New columns need `syncSchemaFromTables` changes × 4 drivers; a new table needs a migration for a single scalar object |
| Header lane keyed by "snapshot exists" instead of a per-provider registry flag | Avoids regenerating `registry/index.js` and editing 100+ provider files for a lane that is pure evidence | Declaring the flag everywhere assumes every gateway emits the headers; declaring it selectively requires per-provider research that would block P1 delivery |
