# Tasks: Quota Tracker Expansion

**Input**: Design documents from `/Users/thanhtu1/persona/9router1/specs/006-quota-tracker-expansion/`
**Prerequisites**: [plan.md](plan.md), [spec.md](spec.md), [research.md](research.md), [data-model.md](data-model.md), [contracts/](contracts/), [quickstart.md](quickstart.md)

**Tests**: INCLUDED. Constitution §V (Evidence-Verified Change, NON-NEGOTIABLE) requires targeted vitest + lint + live evidence on the already-running instance (`http://127.0.0.1:20128`, do NOT open a new port).

**Organization**: grouped by user story from spec.md so each is independently implementable, testable and shippable.

## Format: `[ID] [P?] [Story] Description`

- **[P]**: parallelizable (different files, no dependency on an incomplete task)
- **[Story]**: US1 / US2 / US3 (omitted in Setup, Foundational, Polish)
- Every task names a concrete file path.

## Path Conventions

Dual root: Next.js app under `src/`, engine under `open-sse/` (engine MUST NOT import `src/app`). Tests live in the independent `tests/` package → `cd tests && npx vitest run <path>`.

---

## Phase 1: Setup (Shared Infrastructure)

**Purpose**: read-only baselines and fixtures that later phases assert against.

- [ ] T001 Record the coverage baseline from `docs/quota-tracker-active-inventory.json` (`totalRegistry 179 / active 130 / supported 29 / missingUsage 101`) into `specs/006-quota-tracker-expansion/research.md` under a "Baseline (verified)" heading
- [ ] T002 [P] Add a test fixture module `tests/fixtures/quotaActiveInventory.js` that re-exports the 130 active ids from `docs/quota-tracker-active-inventory.json` so tests never re-parse the doc at runtime
- [ ] T003 [P] Confirm no `open-sse/` → `src/app/` import exists (`rg "^import .*from \"\\.\\./.*src/" open-sse/`), recording the result in `research.md` (constitution §I gate)

---

## Phase 2: Foundational (Blocking Prerequisites)

**Purpose**: the three-source resolver and the envelope normalizer. Every user story consumes these.

**⚠️ CRITICAL**: US1–US3 cannot start until this phase is complete.

- [ ] T004 Create `open-sse/services/quotaSources.js` exporting `QUOTA_SOURCE` (`account-quota` | `rate-limit-header` | `unavailable`) and `resolveQuotaSource(providerId)` that reads `PROVIDERS[id]` registry flags (`usage`, `usageApikey`, new `usageRateLimit`) — registry-driven, no hardcoded provider list
- [ ] T005 Add `resolveUnsupportedReason(providerId)` to `open-sse/services/quotaSources.js` returning one of the fixed reasons (`no_public_endpoint` | `admin_key_required` | `web_only` | `no_request_seen_yet`), driven by `registry category` + `features` flags
- [ ] T006 [P] Create `open-sse/services/usage/normalize.js` exporting `normalizeUsage(raw, { provider, connectionId, source, reason, errorCode })` → envelope `{ supported, source, reason?, errorCode?, updatedAt, plan?, quotas, message?, raw? }`; MUST preserve the legacy `quotas` object untouched and MUST NOT invent numbers
- [ ] T007 [P] Add `mapErrorCode(message)` to `open-sse/services/usage/normalize.js` implementing the exact table in `contracts/quota-response.md` (`auth` / `rate_limit` / `missing_credentials` / `network` / `unsupported`)
- [ ] T008 Write `tests/unit/quota-source-matrix.test.js` asserting every active inventory id resolves to exactly one `QUOTA_SOURCE`, and that today's 29 flagged providers all resolve `account-quota` — run `cd tests && npx vitest run unit/quota-source-matrix.test.js`
- [ ] T009 Write `tests/unit/quota-normalizer.test.js` asserting envelope invariants from `contracts/quota-response.md` rules 3–7 (always-present fields, `reason` ⇔ `supported:false`, empty `quotas` when unavailable, no invented values) — run `cd tests && npx vitest run unit/quota-normalizer.test.js`

**Checkpoint**: `resolveQuotaSource` + `normalizeUsage` green in isolation. No route or UI touched yet.

---

## Phase 3: User Story 1 — Every active provider reports a quota status (Priority: P1) 🎯 MVP

**Goal**: no active provider is silently absent. Supported → live envelope; unsupported → explicit `supported:false` + `reason`, still HTTP 200.
**Independent Test**: `node scripts/quota-coverage-check.mjs --base http://127.0.0.1:20128` reports `inventory=130 resolved=130 unknownIds=0` and exits 0; an unsupported connection returns HTTP 200 with `supported:false` and a non-empty `reason`.

### Tests for User Story 1

- [ ] T010 [P] [US1] Write `tests/unit/quota-response-envelope.test.js` covering the three payload shapes in `contracts/quota-response.md` (supported / rate-limit-header / unavailable) against `normalizeUsage` — run `cd tests && npx vitest run unit/quota-response-envelope.test.js`
- [ ] T011 [P] [US1] Write `tests/unit/quota-coverage-two-way.test.js` implementing SC-001 two-way check: every inventory id has exactly one resolved source, and no resolved provider id exists outside the inventory

### Implementation for User Story 1

- [ ] T012 [US1] Rewrite `GET` in `src/app/api/usage/[connectionId]/route.js` to return the normalized envelope: call `resolveQuotaSource`, run the existing handler through `normalizeUsage`, and return `supported:false` + `source:"unavailable"` + `reason` (HTTP 200) instead of `{ message: "Usage not available for this connection" }` — depends on T004–T007
- [ ] T013 [US1] Keep the OAuth refresh + auth-expired retry behaviour intact in `src/app/api/usage/[connectionId]/route.js`; after a failed refresh path return `supported:false`, `errorCode:"auth"` (HTTP 401 retained only for the credential-refresh failure itself)
- [ ] T014 [US1] Edit `isUsageEligible()` in `src/app/api/providers/client/route.js` so usage-ineligible connections are no longer dropped; emit `usageSource` and `usageReason` per `contracts/providers-client-contract.md`
- [ ] T015 [US1] Add `totals.allConnections` beside the existing `totals.eligibleConnections` in `src/app/api/providers/client/route.js`, keeping `eligibleConnections` meaning "usageSource !== unavailable"
- [ ] T016 [P] [US1] Create `scripts/quota-coverage-check.mjs` implementing the two-way check (inventory ids ↔ `/api/providers/client` provider ids), exit non-zero on any unknown or uncovered id
- [ ] T017 [US1] Verify live on the already-running instance: `curl -s -o /tmp/q.json -w "%{http_code}\n" "http://127.0.0.1:20128/api/usage/<unsupportedConnectionId>"` then `jq '{supported,source,reason,errorCode}' /tmp/q.json` — expect 200 + `supported:false` + reason; record output in `quickstart.md` notes

**Checkpoint**: MVP — coverage is complete and provable; UI not yet updated.

---

## Phase 4: User Story 3 — Consistent, machine-readable quota contract (Priority: P3)

**Goal**: one shape + one error vocabulary for every provider, no per-provider special-casing by consumers.
**Independent Test**: contract conformance test over all resolvable providers passes; a failure of each class (auth / rate limit / network / missing credentials) yields the documented `errorCode`.

> Sequenced after US1 because US1 ships the envelope; US3 hardens it and can ship independently once US1 is green.

### Tests for User Story 3

- [ ] T018 [P] [US3] Write `tests/unit/quota-contract-conformance.test.js` asserting rules 1–8 of `contracts/quota-response.md` across every resolvable provider id (shape, `reason` ⇔ `supported:false`, errorCode vocabulary closure)
- [ ] T019 [P] [US3] Write `tests/unit/quota-error-code-mapping.test.js` covering all five `mapErrorCode` classes with the real provider message strings currently produced by handlers in `open-sse/services/usage/*.js`

### Implementation for User Story 3

- [ ] T020 [US3] Normalize every early-return message path in `open-sse/services/usage.js` (`Usage API not implemented for <provider>`) to route through `normalizeUsage` with `errorCode:"unsupported"` — no behaviour change for existing providers
- [ ] T021 [P] [US3] Add contract notes to `src/shared/constants/providers.js` documenting that `USAGE_SUPPORTED_PROVIDERS` / `USAGE_APIKEY_PROVIDERS` are derived flags and that `usageRateLimit` is the third source (no logic change)
- [ ] T022 [US3] Ensure no secret material reaches the payload: audit `normalizeUsage` and `src/app/api/usage/[connectionId]/route.js` to confirm `accessToken` / `apiKey` / `refreshToken` never enter the returned object or `raw`

**Checkpoint**: contract is frozen and testable; consumers can rely on one shape.

---

## Phase 5: User Story 2 — Tiered rollout by provider type (Priority: P2)

**Goal**: rate-limit-header providers surface a real bounded window instead of "unavailable", then live handlers are wired in feasibility order. Shipping order is quick-wins → API-key quota → conservative web-cookie.
**Independent Test**: with at least one real request recorded, a `usageRateLimit` provider returns `source:"rate-limit-header"` with a `window`; providers without a readable endpoint stay `unavailable` with a reason; no extra upstream request is made just to harvest headers.

### Tests for User Story 2

- [ ] T023 [P] [US2] Write `tests/unit/rate-limit-header-cache.test.js` covering TTL expiry (10 min), 1000-entry eviction (oldest first), per-connection isolation, and that a lookup never triggers an upstream call
- [ ] T024 [P] [US2] Write `tests/unit/quota-rate-limit-source.test.js` asserting a `usageRateLimit` provider with a cached snapshot maps to `source:"rate-limit-header"` with `window`, and without a snapshot maps to `unavailable` + `reason:"no_request_seen_yet"`

### Implementation for User Story 2

- [ ] T025 [US2] Create `open-sse/utils/rateLimitHeaderCache.js` exporting `recordRateLimitHeaders(connectionId, headers)` / `getRateLimitSnapshot(connectionId)` with TTL 10 min and max 1000 entries (evict oldest); no persistence, no import from `src/`
- [ ] T026 [US2] Parse the documented header families in `open-sse/utils/rateLimitHeaderCache.js`: `x-ratelimit-limit-*` / `x-ratelimit-remaining-*` / `x-ratelimit-reset-*` (Go-style durations) and `anthropic-ratelimit-*`, reusing the duration parser pattern from `open-sse/services/usage/groq.js`
- [ ] T027 [US2] Call `recordRateLimitHeaders(connectionId, providerResponse.headers)` in `open-sse/handlers/chatCore/nonStreamingHandler.js` (~line 452, next to the existing `upstreamResponseHeaders(providerResponse.headers)` call) — fail-open in try/catch
- [ ] T028 [US2] Call `recordRateLimitHeaders(connectionId, providerResponse.headers)` in `open-sse/handlers/chatCore/streamingHandler.js` (~line 124) — fail-open in try/catch
- [ ] T029 [US2] Wire the header source into `getUsageForProvider` in `open-sse/services/usage.js`: when `resolveQuotaSource(provider) === "rate-limit-header"`, build the envelope from `getRateLimitSnapshot(connectionId)` instead of calling a quota endpoint (currently only `groq` uses a models-list trick — migrate it onto the cache path, keeping its existing tests green)
- [ ] T030 [P] [US2] Add `usageRateLimit: true` to `features` in the registry entries confirmed as header-only in `docs/quota-tracker-active-inventory.json` (start with `open-sse/providers/registry/groq.js`; extend only after the endpoint survey in T031)
- [ ] T031 [US2] Survey the 52 apikey + 35 freeTier missing providers in `docs/quota-tracker-active-inventory.json` and write the findings table (provider → real endpoint? → stored-credential readable? → source) into `research.md`; mark web-only ones `unavailable`/`web_only` per clarification Q1
- [ ] T032 [US2] Implement live handlers for the confirmed quick-win providers from T031 by following the `open-sse/services/usage/deepseek.js` pattern (one file per provider under `open-sse/services/usage/`), and register each in `USAGE_HANDLERS` in `open-sse/services/usage.js`
- [ ] T033 [P] [US2] Set `usage: true` (+ `usageApikey: true` where the credential is an API key) in each newly wired registry file under `open-sse/providers/registry/` so `USAGE_SUPPORTED_PROVIDERS` / `USAGE_APIKEY_PROVIDERS` pick them up automatically
- [ ] T034 [P] [US2] Add one test per newly wired handler under `tests/unit/<provider>-usage.test.js` following `tests/unit/kimi-usage.test.js` (mock `proxyAwareFetch`, assert success + auth-failure + missing-credential paths)
- [ ] T035 [US2] Bundle `unavailable` rendering in the quota UI: in `src/app/(dashboard)/dashboard/usage/components/ProviderLimits/index.js` render a muted "Not available" badge with `usageReason` for rows whose `usageSource === "unavailable"`, and never render a progress bar for them
- [ ] T036 [US2] Extend `parseQuotaData(provider, data)` in `src/app/(dashboard)/dashboard/usage/components/ProviderLimits/utils.js` to read `supported`/`source`/`reason` and return an empty quota list for `unavailable` (no fabricated rows)

**Checkpoint**: US1 + US2 + US3 all independently functional; coverage grows batch by batch.

---

## Phase 6: Polish & Cross-Cutting Concerns

- [ ] T037 [P] Regenerate `docs/quota-tracker-active-inventory.json` and `docs/quota-tracker-active-inventory.md` via `scripts/regenerate-quota-inventory.mjs` (new: emit `usageSource` per entry) and refresh the status table in `docs/QUOTA-TRACKER-README.md`
- [ ] T038 [P] Update `docs/QUOTA-TRACKER-README.md` contract section to match `contracts/quota-response.md` (the doc currently lists a `quotas` **array** with `limit`/`remaining` — actual shape is an **object** with `total`/`remainingPercentage`)
- [ ] T039 Run the full targeted suite and record real counts: `cd tests && npx vitest run unit/quota-source-matrix.test.js unit/quota-normalizer.test.js unit/quota-response-envelope.test.js unit/quota-coverage-two-way.test.js unit/quota-contract-conformance.test.js unit/quota-error-code-mapping.test.js unit/rate-limit-header-cache.test.js unit/quota-rate-limit-source.test.js unit/kimi-usage.test.js unit/ollama-usage.test.js`
- [ ] T040 Run `npx eslint open-sse/services/quotaSources.js open-sse/services/usage.js open-sse/services/usage/normalize.js open-sse/utils/rateLimitHeaderCache.js 'src/app/api/usage/[connectionId]/route.js' src/app/api/providers/client/route.js scripts/quota-coverage-check.mjs` and fix all reported issues
- [ ] T041 Execute the full `quickstart.md` flow against `http://127.0.0.1:20128` and record each observed result (HTTP codes, `supported` values, coverage counts) back into `quickstart.md`
- [ ] T042 Compare the test run against `tests/__baseline__/known-fails.txt` (`node tests/__baseline__/verify-no-regression.mjs`) and confirm no new red entries

---

## Dependencies & Execution Order

### Phase Dependencies

- **Setup (Phase 1)**: no dependencies.
- **Foundational (Phase 2)**: after Setup. **BLOCKS US1, US2, US3.**
- **US1 (Phase 3)**: after Foundational. Ships the MVP.
- **US3 (Phase 4)**: after US1 (hardens the envelope US1 introduces).
- **US2 (Phase 5)**: after Foundational; its header-cache tasks (T025–T029) are independent of US1/US3 and can start in parallel, but T030–T036 land after US1's `usageSource` plumbing exists.
- **Polish (Phase 6)**: after all chosen stories.

### Story dependencies at a glance

| Story | Depends on | Blocks |
|---|---|---|
| US1 (P1, MVP) | Phase 2 | US3, US2 UI tasks |
| US3 (P3) | US1 | — |
| US2 (P2) | Phase 2 (T025–T029 free), US1 (T030–T036) | — |

### Within each story

Tests first (they must fail), then engine modules, then routes, then UI.

### Parallel opportunities

- Phase 1: T002, T003 together.
- Phase 2: T006 + T007 (same file — sequence them), T008 + T009 (different files).
- US1: T010 + T011 in parallel; T016 parallel with T012–T015.
- US3: T018 + T019 parallel; T021 independent.
- US2: T023 + T024 parallel; T025 → T026 → (T027 ‖ T028) → T029; T030 ‖ T031; T032 + T034 per provider; T033 per provider; T035 + T036 touch different files and can run together.

---

## Parallel Example: User Story 1

```bash
# 1) tests first (different files)
cd tests && npx vitest run unit/quota-response-envelope.test.js    # T010
cd tests && npx vitest run unit/quota-coverage-two-way.test.js     # T011

# 2) engine/route work
#    T012/T013 → src/app/api/usage/[connectionId]/route.js
#    T014/T015 → src/app/api/providers/client/route.js
# 3) coverage script (independent file)
node scripts/quota-coverage-check.mjs --base http://127.0.0.1:20128   # T016
```

---

## Implementation Strategy

### MVP first (User Story 1 only)

1. Phase 1 → Phase 2 (foundation).
2. Phase 3 (US1) — envelope + no-drop client route + coverage script.
3. **STOP and VALIDATE**: run `scripts/quota-coverage-check.mjs` against `:20128`, confirm 130/130 resolvable and one live unsupported connection returns 200 + `supported:false` + reason.
4. Demo: quota page lists every connected provider with either data or an explicit "Not available" reason.

### Incremental delivery

1. Foundation → US1 (MVP) → validate → deploy.
2. + US3 (contract freeze) → validate → deploy.
3. + US2 in batches (rate-limit-header source, then provider-by-provider handlers) → validate after each batch.
4. Polish: regenerate inventory, refresh docs, full targeted suite, live quickstart pass.

### Notes

- Never open a second server; every live check targets `http://127.0.0.1:20128`.
- `[P]` = different files, no dependency on an incomplete task.
- Tests must fail before implementation in each story phase.
- Do not fabricate quota numbers for `unavailable` providers — that is the one non-negotiable from clarification Q1.
