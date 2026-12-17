# Implementation Plan: Plan-Execute Combo Latency & Continuation Reliability

**Branch**: `035-plan-execute-latency` | **Date**: 2026-12-16 | **Spec**: [spec.md](./spec.md)

**Input**: Feature specification from `/specs/035-plan-execute-latency/spec.md`

## Summary

Live measurement of combo `auto` (strategy `plan-execute`, planner = `brain`) showed simple requests taking **44–75 s**, with one **141 s** worst case, while the `worker` smart combo answered the same prompt in **2–5 s**. The dominant avoidable cost is not member failover and not a single slow model "thinking" for 60 s; it is (1) a serial non-streaming planner-first tax on every fresh turn, (2) output-truncation-driven length-continuation chaining across slow free planner members that consumes the full 60 s planner budget and triggers worker fallback, and (3) a possible outer retry that can re-run a second full plan-execute cycle. Free-provider quota exhaustion and concurrent agent sessions amplify all three.

The fix reuses existing fail-open, continuation, timeout, and combo-resilience mechanisms rather than rewriting the router: give the planner its own output budget, bound continuation legs for planner panels, propagate the internal/`skipContinue` flag through combo callbacks to prevent re-planning, add a simple-turn fast path with a short planner wait, bring plan-execute to feature parity with orchestrate/fusion on resilience arguments, and extend echo detection for leaked internal orchestration text. All new budgets are config-driven with safe defaults; no new hardcoded operational thresholds and no provider-agnostic engine coupling.

This is a distinct follow-up to the already-delivered `034-combo-failover-latency` (member fast-fail, bench, hedging, health cache, parallel probing). Member-level failover behavior is preserved and must not regress.

## Technical Context

**Language/Version**: JavaScript (Node ≥22.5 runtime constraint; Next.js 16 web app; `open-sse/` engine is standalone and must not import from `src/app/`).

**Primary Dependencies**: Existing only — `better-sqlite3` (optional native DB driver), `ws`; no new dependency. Combo orchestration, length continuation, smart routing, and health/bench modules already exist under `open-sse/services/`.

**Storage**: SQLite via `src/lib/db/` (`settings.comboStrategies` JSON config; `comboTraces`, `requestDetails`, `usageHistory` JSON trace/usage records). No SQL schema migration is expected — new tuning keys live in the existing settings JSON and new trace fields live in existing JSON `attempts`/`data` blobs. Secrets/keys are never written to logs, planner/worker prompts, or trace fields.

**Testing**: Vitest (`tests/vitest.config.js`); targeted unit files already exist — `tests/unit/combo-plan-execute.test.js`, `combo-length-continuation.test.js`, `combo-failover-latency.test.js`, `combo-orchestrate.test.js`, `combo-error-resilience.test.js`, `combo-empty-failover.test.js`. Regression gate: `node tests/__baseline__/verify-no-regression.mjs` against `tests/__baseline__/known-fails.txt` (~938 pass / ~64 pre-existing fail on a plain checkout). Lint: `npx eslint` on changed files.

**Target Platform**: Local 9Router gateway/web service + published CLI/library; live verification against the already-running instance on port **20128** (`/v1`, dashboard `/dashboard`). A second server/port MUST NOT be started.

**Project Type**: Web service + routing library (monorepo `9router-app` root + `cli/`); engine code in `open-sse/`, app glue in `src/sse/`.

**Performance Goals**: For simple fresh-turn `auto` requests with a healthy worker, median end-to-end latency ≤ 15 s and no wait for the full planning timeout when a worker can answer (SC-001); ≤ 1 planning cycle per non-retried turn (SC-002); continuation hops bounded with zero planner timeouts caused by truncated planner output (SC-003); zero internal-prompt echo leaks (SC-004); fail-open answer or graceful response on planner/continuation failure (SC-005).

**Constraints**: Fail-open only — a planner, continuation, echo-filter, or recovery error must never hard-fail a request, drop the last combo member, or throw into the client. Per-turn cycle bound must not block explicit client retries. Continuation bounds must not truncate legitimate long answers. Echo filtering is conservative (clear internal markers only) and fails open to the original response on filter error. No new hardcoded thresholds; tuning via existing `comboStrategies`/settings/env paths with defaults that preserve current behavior unless tuned.

**Scale/Scope**: Combos up to ~60 members (`worker`); planner combo `brain` has 5 members (`cmc/deepseek/deepseek-v4.1-flash`, `cmc/reflection/beam-contributor:free`, `cmc/stealth/glyph-cluster:free`, `cmc/recursive/flint-v1.1:free`, `vertex-ai-express/gemini-3.1-pro-preview`). Observed high concurrency from multiple agent sessions sharing free-provider quota.

## Constitution Check

*GATE: Passed before planning; re-verify after implementation design and before tasks.*

- **I. Provider-Agnostic Engine — PASS.** All routing/continuation/orchestration changes stay in `open-sse/services/combo.js` and `open-sse/services/lengthContinuation.js` (engine) with app glue limited to `src/sse/handlers/chat.js`. No `src/app/` or Next.js API import is added to `open-sse/`; the engine remains usable standalone. The `skipContinue`/internal-leg propagation across the combo callback is glue in `src/sse/`; the cycle/continuation bounds themselves are enforced in the engine.
- **II. Format Fidelity Through Translators — PASS (with fixture requirement).** No new ad-hoc format/translator rewrite is introduced; continuation reuses the existing `buildContBody`, seam/overlap, and SSE/JSON leg handling. If response normalization or leg splicing is touched, changes MUST be covered by fixture tests under `tests/` (extend `combo-length-continuation.test.js`); role/block/model strings come from existing config/schema constants, not new literals.
- **III. Fail-Open, Degrade Gracefully — PASS (core of this feature).** Planner timeout/empty/malformed → existing `callWorkers` direct path; continuation hop/time exhaustion → best accumulated answer with a normal stop; at-most-one cycle must still permit explicit client retries and legitimate long-answer continuation; echo detection/filter errors fail open to the original response; no last-member drop and no infinite retry. Failed/timed-out upstreams continue through existing `markComboMember`/cooldown/health paths rather than silent infinite retries.
- **IV. Config-Driven, Never Hardcoded — PASS.** Reuse `comboStrategies.<combo>.orchestrateTuning` (the existing path plan-execute already reads for `plannerTimeoutMs`), settings, and the existing `COMBO_CONTINUE_MAX_HOPS` env (`lengthContinuation.js:11`, default 4). New planner output budget, fast-path threshold, panel continuation hop/time, and echo-marker additions are config/tuning-sourced with safe defaults. The global 60 s `ORCHESTRATE_DEFAULTS.plannerTimeoutMs` default is left unchanged to avoid altering `orchestrate`; the short budget is applied to combo `auto` via tuning. No provider registry hand-edits; no new dependency.
- **V. Evidence-Verified Change — PASS (verification required before handoff).** Done means targeted vitest green (not raw full-suite green — the repo has a large pre-existing red set), `node tests/__baseline__/verify-no-regression.mjs` shows no new failures vs `tests/__baseline__/known-fails.txt`, `npx eslint` clean on changed files, and a live unique-nonce before/after check against the already-running port 20128. Completion reporting must separate verified (test counts, lint exit, live HTTP/trace evidence) from not-verified. Before editing engine code, implementer MUST read `docs/ARCHITECTURE.md` and `open-sse/AGENTS.md` (both present).

**Platform & data constraints acknowledged**: SQLite via `@/lib/db`/existing JSON settings (no new migration expected); no `.env*` reads; secrets/keys absent from logs, planner/worker prompts, and traces; dashboard/API auth posture unchanged; `9router-app` and `cli/` versions/builds stay independent.

## Project Structure

### Documentation (this feature)

```text
specs/035-plan-execute-latency/
├── spec.md              # Feature specification (done)
├── plan.md              # This file
├── research.md          # Live deep-dive evidence, root cause, alternatives
├── data-model.md        # Tuning config, orchestration trace, continuation state
├── quickstart.md        # Before/after live + test verification commands
├── contracts/
│   └── orchestrate-tuning.example.json
├── checklists/
│   └── requirements.md  # Spec quality checklist (done)
└── tasks.md             # /speckit.tasks output — NOT created by /speckit.plan
```

### Source Code (repository root)

```text
open-sse/services/
├── combo.js                 # handlePlanExecuteChat (~2437), planner budget (~2486),
│                            #   plan body (~2505), callWorkers/workerOrder (~2450),
│                            #   isFreshUserTurn gate (1815, used 2481), ORCHESTRATE_DEFAULTS (2029),
│                            #   continueOnLength/Json call sites (1417/1377),
│                            #   handleOrchestrateChat (2185) / handleFusionChat (1848) resilience parity
└── lengthContinuation.js    # MAX_HOPS env (11), continueOnLength (234), buildContBody (201),
                             #   nextLeg model rotation + maxAttempts (~470), skip/maxHops options

src/sse/handlers/
└── chat.js                  # multi() wiring for fusion/orchestrate/plan-execute (354-378),
                             #   tuning ternary (368), resilience args (374-378),
                             #   nested combo path (539, 568-617), combo callbacks 5-arg calls (357, 617),
                             #   outer continueOnLength contOpts + skipContinue:true (863-873)

tests/unit/
├── combo-plan-execute.test.js
├── combo-length-continuation.test.js
├── combo-failover-latency.test.js
├── combo-orchestrate.test.js
├── combo-error-resilience.test.js
└── combo-empty-failover.test.js
```

**Structure Decision**: Single web-service/engine repository. Engine changes stay in `open-sse/services/`, request glue in `src/sse/handlers/chat.js`, and behavior coverage extends the existing `tests/unit/combo-*.test.js` files. No new project, service, port, or storage engine.

## Root Cause & Fix Mechanisms (from the live deep-dive)

Evidence and exact measurements are in [research.md](./research.md); config/trace shapes in [data-model.md](./data-model.md). Summary of the three layers and the available mechanisms:

### Why `auto` is slow

1. **Planner-first serial tax (fixed cost).** `auto` is `plan-execute` with `judgeModel/plannerModel = brain`. `handlePlanExecuteChat` runs the planner panel non-streaming before any worker byte (`combo.js:2440` planner default `brain`; worker preference only applies after planning, `~2450`). The planner prompt is large (~9.4k input tokens). Healthy deepseek planner calls take ~3–18 s (occasionally 27–47 s under load); because the panel is non-streaming, TTFB ≈ total time. For a trivial turn this planning step is pure overhead — `worker` direct is ~2–5 s.
2. **Truncation → continuation → failover amplification (the 60 s timeout).** The planner body spreads the client body and keeps the client's small `max_tokens` (`combo.js` plan body `{ ...rest, stream:false }`). A capped planner response finishes `length`; `lengthContinuation` appends the assistant partial + `CONTINUE_PROMPT` and rotates to the next brain member (`nextLeg`: `models[(from+hops+attempt) % models.length]`, `maxAttempts = models.length-1`, `maxHops = COMBO_CONTINUE_MAX_HOPS ?? 4`). Brain fallbacks are mostly free and slow when congested (`flint` TTFT 20–34 s, deepseek 15–67 s) or fast errors (glyph/beam/gemini). Serial continuation legs plus failover consume the outer `plannerTimeoutMs = 60000` (`ORCHESTRATE_DEFAULTS`, `combo.js:2031`; `auto` has no `orchestrateTuning` override), producing `brain failed 504 timeout ms≈60001`, then worker fallback (another 8–38 s). The 60 s is a shared panel budget consumed by waiting + chained legs, not one model thinking for 60 s.
3. **Upstream congestion / quota exhaustion (amplifier).** Many concurrent agent sessions share the free pool; direct deepseek (no combo) measured 16/67/64 s, and worker failover logged `github 429`, `zro 402`, `vertex-ai-express 403 billing`, `runcrate 503 free off`, `cloudflare 429 daily neurons`, `xkiro`/`bzl` quota. This both slows live members and removes fast failover alternatives.

A separate, not-100%-confirmed observation: the 141 s request produced **two full plan-execute cycles** (traces A 09:07:29–09:08:40 and B 09:08:40–09:09:50 UTC, same nonce), each with its own brain 60 s timeout. Continuation of a worker/brain leg normally rotates provider members and a continuation turn is routed straight to worker (`isFreshUserTurn` gate, `combo.js:2481`), so the second planner cycle implies an outer re-entry/retry. The likely gap: the outer `continueOnLength` uses `{ models:[modelStr], from:0, skipContinue:true }` (`chat.js:863-873`), but the combo callbacks at `chat.js:357` and `chat.js:617` call `handleSingleModelChat(...)` with five arguments, leaving `skipContinue=false` for combo-internal legs, so an internal continuation can re-enter outer continuation/planning. Exact outer trigger should be confirmed with runtime `PLAN-EXECUTE`/`COMBO` logs during implementation; FR-004/SC-002 bound and regression-test the behavior regardless.

### Fix mechanisms — A: available immediately via config/env (no engine code)

| Lever | Mechanism | Effect / trade-off |
|---|---|---|
| `comboStrategies.auto.orchestrateTuning.plannerTimeoutMs = 12000–15000` | Existing path plan-execute already reads (`chat.js:368/587` → `tuning`; `combo.js:2486-2488`); timeout already fail-opens to `callWorkers` | Removes the 60 s wait. May cut a genuinely useful long plan on hard tasks — mitigated by fast-path (B3); do not lower the global orchestrate default. |
| `comboStrategies.auto.fallbackStrategy = "smart"` | Existing strategy switch; `worker`/`brain` already use smart + Jev router + bench/hedging | Removes planner-first tax entirely (~3 s like `worker`), but gives up multi-step plan-execute quality. Operational choice, not a code change. |
| `COMBO_CONTINUE_MAX_HOPS` env (default 4) | Existing global continuation bound (`lengthContinuation.js:11`) | Coarse global cap on continuation legs; helps all combos but cannot target planner panels and may shorten legitimate long answers. Prefer per-panel bound (B2). |
| Client `max_tokens ≥ 400` | Avoids planner/answer truncation for that caller | Client-side only; not a server-wide fix. |

### Fix mechanisms — B: root-cause code changes (small, reuse existing hooks; spec 035 FR-001…FR-008)

1. **Planner output budget (FR-001).** In `handlePlanExecuteChat`, destructure/remove `max_tokens` from the planner `base`/`planBody` spread and set a dedicated `plannerMaxTokens` (tuning/config, safe default ~1024–2048). Prevents truncated planner output from entering length-continuation. Fail-open: if the planner still truncates/errors, existing worker fallback applies.
2. **Bound planner-panel continuation (FR-005).** Pass a small `maxHops`/`maxAddedMs` (or disable answer-style continuation) for `isPanel` planner calls at the `combo.js:1417/1377` continuation boundary; `continueOnLength` already accepts `maxHops` and `nextLeg` already computes bounded `maxAttempts`. Keeps continuation for real worker answers but stops planner panels from chaining across slow brain members.
3. **Propagate internal/`skipContinue` + at-most-one cycle (FR-004).** Forward the internal-leg/`skipContinue` option through the combo `handleSingleModel` callbacks (`chat.js:357` dispatch path and `chat.js:617` nested/`handleComboChat` path) so combo-internal continuation cannot re-enter the outer planner/continue loop; mark continuation/recovery legs as the same turn/cycle. Explicit client retries and legitimate long-answer continuation remain allowed.
4. **Simple-turn fast path + planner wait + resilience parity (FR-002/FR-003).** Extend the existing `isFreshUserTurn` gate (`combo.js:1815`, used at `2481`) with a conservative simple-turn condition (short, no tools, low heuristic level — `getTaskLevel` already exists at `combo.js:40`; `SMART_SIGNAL` heuristic at `948`) to call `callWorkers` directly; complex/agentic turns keep planning. Apply the short `plannerTimeoutMs` via tuning (A1). Add the missing resilience arguments to the `handlePlanExecuteChat` signature (`combo.js:2437`) — `signal`, `attemptTimeoutMs`, `hedgeDelayMs`, `midStreamRecovery` — which `chat.js:374-378` already passes and `handleOrchestrateChat` (`2185`)/`handleFusionChat` (`1848`) already accept, forwarding them to planner/worker calls for parity with spec 023/034.
5. **Internal-echo leak filter (FR-007).** Extend the existing `detectWallNotice`/`peekStreamForContent` echo path (`src/sse/handlers/chat.js`) and/or combo echo classification with clear internal markers (`[EXECUTION PLAN FROM BRAIN]`, `You are the BRAIN`, routing/skill-selection fragments such as `skipped: none` / `add when:`); block delivery and treat as a recoverable echo/failover. Filter errors fail open to the original response.
6. **Observability (FR-008).** Record cycle count, planner status/budget/ms, continuation hops, worker fallbacks, timeout/fallback reasons, and echo-block in the existing combo trace/usage JSON so SC-001/002/004 are verifiable. No new secret-bearing fields.

### Trade-offs / rejected alternatives

- Lowering the **global** 60 s planner default was rejected because it also changes `orchestrate`; use per-combo `orchestrateTuning` for `auto` and/or the simple-turn fast path.
- Switching `auto` fully to `smart` is a valid operational shortcut (A2) but removes plan-execute quality for hard multi-step tasks; it is documented as an option, not the default code outcome.
- A hard continuation hop cap alone (A3) is global and can truncate real long answers; per-panel/per-turn bounds (B2/B3) are more precise.
- A larger planner output budget spends some extra planner tokens but is far cheaper than the continuation+failover storm it prevents.
- Echo filtering must be conservative and fail-open; false positives that drop a real answer are worse than missing an occasional marker, so only unambiguous internal wrappers/markers are blocked.

## Verification & Live Evidence Plan

- **Before/after live (port 20128 only, no new server):** unique-nonce streaming requests, `max_tokens` ≥ 400, against `auto`, `worker`, and `cmc/deepseek/deepseek-v4.1-flash`; record HTTP/total/TTFB and served model (the `/tmp/bench-auto.sh` pattern from the deep-dive). Query `comboTraces`/`requestDetails` read-only by nonce/time for planner ms, 504 timeouts, cycle count, continuation legs, and echo markers. Baseline (2026-12-16): `auto` 63.5/44.5/74.6 s, `worker` 4.6/2.0 s, direct deepseek 16/67/64 s; worst-case 141 s with two 60 s brain timeouts.
- **Unit tests:** extend `combo-plan-execute`, `combo-length-continuation`, `combo-failover-latency`, `combo-orchestrate`, `combo-error-resilience`; run `cd tests && npx vitest run unit/<file>.test.js` (or `npx vitest run --config tests/vitest.config.js tests/unit/<file>.test.js` from repo root). Cover: planner output budget not truncated, panel continuation hop bound, single cycle / `skipContinue` propagation, simple-turn fast path, planner timeout → worker, echo block + fail-open, no last-member drop.
- **Regression/lint:** `node tests/__baseline__/verify-no-regression.mjs` (no new entries vs `tests/__baseline__/known-fails.txt`); `npx eslint` on changed files.
- **Before editing:** read `docs/ARCHITECTURE.md` and `open-sse/AGENTS.md`. Git: feature branch only; never push protected branches, never `reset --hard`/`stash`/`clean` a dirty tree, never read `.env`.
- Report must separate verified results (commands, counts, live status/trace) from anything not verified (e.g. exact outer double-cycle trigger if runtime logs remain inconclusive).

## Complexity Tracking

No constitution violations and no complexity-tracking exceptions are required. The work extends existing engine/glue/test/tuning mechanisms, stays provider-agnostic and fail-open, adds no dependency or storage migration, and preserves the already-delivered 034 failover behavior.
