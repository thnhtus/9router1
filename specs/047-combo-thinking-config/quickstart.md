# Phase 1 Quickstart: Per-Member Thinking Configuration in Combo

**Feature**: 047-combo-thinking-config · **Date**: 2026-12-29

Validation / run guide. Implementation details belong in `tasks.md`; this file lists
runnable scenarios that prove the feature works end-to-end.

## Prerequisites

- Repo installed (`npm install` already done).
- Node ≥22.5; tests run via `cd tests && npx vitest run <path>`.
- A 9Router instance running on **20128** (reuse the already-running process; do not start a new port).

## Global assertions

Run after implementation:

```bash
cd /Users/thanhtu1/persona/9router1/tests
npx vitest run unit/combo-thinking-parse.test.js unit/combo-thinking-injection.test.js unit/combo-thinking-unsupported.test.js unit/combo-thinking-ui.test.js unit/combo-thinking-picker.test.js unit/combo-thinking-cache.test.js
npx eslint src/lib/db/repos/combosRepo.js src/lib/db/repos/comboThinking.js src/lib/db/schema.js src/lib/db/migrations/018-combo-thinking-config.js src/lib/db/migrations/index.js src/app/api/combos/route.js src/app/api/combos/[id]/route.js open-sse/services/combo.js open-sse/services/comboTrace.js open-sse/services/responseCache.js open-sse/handlers/chatCore.js src/app/\(dashboard\)/dashboard/combos/page.js
node tests/__baseline__/verify-no-regression.mjs
```

Expected:
- New tests pass; existing combo tests unchanged (backward compat).
- Lint clean on changed files.
- Baseline regression gate reports no new failures.

## Scenario A — Per-member override (US1 / FR-001, FR-002, FR-005)

1. Create a combo with members `openai/gpt-5` and `anthropic/claude-sonnet-4.5`.
2. Set `thinking: { "openai/gpt-5": "high" }` (leave the other member absent).
3. Send a request with **no** request-level thinking field (`reasoning_effort`/`thinking` absent).
4. Route a request that lands on `openai/gpt-5`.
   - **Expected**: upstream request for `gpt-5` carries `reasoning_effort: "high"` (OpenAI format) — per `getThinkingLevels`.
   - **Expected**: routing to `claude-sonnet-4.5` carries no thinking field (inherits request-level = none).

## Scenario B — Request-level precedence (US1 scenario 3, FR-002)

1. Same combo as A.
2. Send `reasoning_effort: "medium"`.
3. Route to `gpt-5` (configured `high`) and to `claude-sonnet-4.5` (no per-member config).
   - **Expected**: `gpt-5` uses `high`; `claude` uses `medium`.

## Scenario C — Request-level disabled still honors per-member (Q1, EC-003)

1. Same combo as A; send `enable_thinking: false` / `reasoning_effort: "none"`.
2. Route to `gpt-5` (configured `high`).
   - **Expected**: `gpt-5` still gets `high` (per-member wins).
   - **Expected**: a member with `auto`/absent config gets no thinking.

## Scenario D — Non-thinking member (US2, FR-003 / FR-005)

1. Add a member whose model has `reasoning: false` (e.g. a non-thinking model) with `thinking: "high"`.
2. Send a request that lands on it.
   - **Expected**: no thinking fields in upstream request; request succeeds; no cooldown/bench/drop; debug log records the FR-003 strip message (`Member {model} has no thinking support; thinking stripped`).

## Scenario E — Persistence round-trip (FR-001)

1. Open the combo editor, set a member's thinking level, save.
2. Reload the combo page; re-read the combo via `GET /api/combos`.
   - **Expected**: the `thinking` map retains the saved level.
3. Set the member back to `Auto`; save.
   - **Expected**: the member's key is removed from `thinking` (not stored as empty/null value).

## Scenario F — Cache invalidation (FR-007)

1. Produce a response for the combo with a given `thinking` map (cache hit on second identical request).
2. Change a member's thinking level (e.g. `low` → `high`) and save.
3. Send the same request again.
   - **Expected**: new cache key (hash changed) → response recomputed, not served from stale cache.

## Scenario G — UI picker (US3/FR-004)

1. Open combo editor with a reasoning-capable member.
   - **Expected**: dropdown shows `Auto` + that member's `getThinkingLevels(provider, model)` levels.
2. Open with a non-reasoning member.
   - **Expected**: dropdown disabled, shows `—`.
3. Set a level; member display shows suffix ` (level)`; `Auto` shows no suffix.

## Live smoke (20128)

```bash
curl -s http://localhost:20128/api/combos | jq '.combos[] | select(.name=="<test combo>") | .thinking'
```

- **Expected**: the `thinking` field is present and matches what was saved.

> Do not start a new server/port. Use the already-running 20128 instance.
> Completion report must separate what was verified (command + result) from what was not.

## Notes

- Tests that need the DB use the existing test harness/SQLite layer; do not rely on a fresh in-memory DB beyond the existing test patterns (e.g. `tests/unit/combo-credit-fallback.test.js`).
- `tests/__baseline__/known-fails.txt` pre-existing reds are not regressions.