# Data Model: Plan-Execute Combo Latency & Continuation Reliability

**Feature**: `035-plan-execute-latency` | **Date**: 2026-12-16 | **Spec**: [spec.md](./spec.md) | **Plan**: [plan.md](./plan.md)

No SQL schema migration is expected. Configuration lives in the existing `settings.comboStrategies` JSON; traces live in existing JSON columns (`comboTraces.attempts`, `requestDetails.data`). Continuation state is in-memory stream state only. Secrets/API keys are never added to any new field, log, planner prompt, or trace.

## 1. Orchestration Budget (config, per combo)

Stored under `settings.comboStrategies.<comboName>` (for this feature: `auto`). Existing keys: `fallbackStrategy`, `judgeModel`, `plannerModel`, `routerModel`, `shuffle`, `attemptTimeoutMs`, `hedgeDelayMs`, `midStreamRecovery`, `dropFails`, `orchestrateTuning`, `fusionTuning`.

| Key | Type | Default | Status / source |
|---|---|---|---|
| `orchestrateTuning.plannerTimeoutMs` | number (ms) | `60000` (`ORCHESTRATE_DEFAULTS.plannerTimeoutMs`, `combo.js:2031`) | **Existing read path** for plan-execute via `chat.js:368/587` ternary → `tuning` → `combo.js:2486`. Set `auto` to ~12000–15000. |
| `orchestrateTuning.plannerMaxTokens` | number (output tokens) | `2048` (`ORCHESTRATE_DEFAULTS.plannerMaxTokens`) | **Implemented (FR-001).** Planner body gets a floor of this budget; the worker keeps the client cap. |
| `fastPath.enabled` | boolean | `false` | **Implemented (FR-003).** Opt-in; existing plan-execute combos keep full planning. |
| `fastPath.maxInputChars` | number | `4000` | **Implemented.** Current-user-turn text length limit. |
| `fastPath.requireNoTools` | boolean | `true` | **Implemented.** Tool-bearing turns always plan. |
| `fastPath.maxTaskLevel` | number (L1–L4) | `2` | **Implemented.** Uses the existing `getTaskLevel()` heuristic. |
| `continuation.panelMaxHops` | number (legs) | `0` (no override) | **Implemented (FR-005).** When > 0, nested combos use it for the planner/panel answer via the `PANEL_CONTINUATION` symbol. |
| `continuation.maxAddedMs` | number (ms) | `0` (no override) | **Implemented (FR-005).** Hard wall-clock cap across continuation legs in `continueOnLength`/`continueJsonOnLength`. |
| `echo.blockMarkers` | string[] (constant) | built-in conservative markers | **Implemented (FR-007)** as `detectInternalEchoMarker()` in `responseNormalize.js`: strong markers (`[EXECUTION PLAN FROM BRAIN]`, `You are the BRAIN`, `You are the PLANNER…`) plus weak routing fragments only with plan context. |

Target example (all keys below are now read by `resolvePlanExecuteOptions()`): see [`contracts/orchestrate-tuning.target.example.json`](./contracts/orchestrate-tuning.target.example.json).

## 2. Request Orchestration Trace (existing JSON, additive optional fields)

`comboTraces` row (already written by `startComboTrace` / `trace.run`):

- Existing: `id`, `combo`, `strategy` (`plan-execute` / `smart` / …), `startedAt`, `endedAt`, `status` (`answered` / `failed`), `cost`, `attempts[]`.
- `attempts[]` existing: `{ model, status, code, reason, ms, cost, tokens:{in,out}, assignment, at, kind }`.
- Additive optional fields for FR-004/FR-008/SC-002 (all inside existing JSON, no migration):
  - `cycleCount` (number) — process-local plan-execute cycles for one correlation tag (15 s TTL); **implemented** as a debug/verification signal, not a hard block (explicit retries are legitimate).
  - `entry` (`fresh` | `fast-path` | `reentry-skipped`) and `corr` — **implemented**.
  - planner outcome fields: `plannerStatus`, `plannerMs`, `plannerBudgetMs`, `plannerOutputBudgetTokens`, `plannerTruncated`, `plannerContinuationHops` — **implemented**.
  - `echoBlocked` (boolean) + `echoMarker` (matched class only) — **implemented** on combo echo failover.
  - `probe` (`won` | `cancelled` | `failed`) — **implemented** for spec 034 parallel probing.
  - `continuationHops` / `continuationReason` — **implemented** via `onHops` callback from `continueOnLength`/`continueJsonOnLength` into the combo trace attempt; `continuationLegs[]` remains derivable from usage/requestDetails. Same-request re-entry is guarded with a `WeakSet` of executed body objects (`entry=reentry-skipped`); explicit retries with a new body start a new cycle.

`requestDetails.data` remains the per-upstream-call JSON (`provider`, `model`, `status`, `latency`, `tokens`, `request.messages`, error). Continuation legs are identifiable by the appended assistant partial + `CONTINUE_PROMPT` user turn. No schema change; new keys are optional and older rows simply lack them.

## 3. Continuation State (in-memory, not persisted)

Owned by the `continueOnLength` / `continueJsonOnLength` stream wrappers (`lengthContinuation.js`):

- Accumulated visible `text` / `legText` / `prevLegText`.
- `cutReason` (`length` / `eof` / `leaked_tool_call` / `bare_file_list` / incomplete stop), `hops`, `seam` overlap state, `idxOffset`/sequence offsets, carried `usage`, `legUsage`, `hasTools`, `legSawFinish`, `legSawReasoning`.
- `nextLeg` rotation: `models[(from + hops + attempt) % models.length]`, bounded `maxAttempts = models.length - 1` and `maxHops`; requires an ok SSE candidate, cancels failed candidates.

This state is per-response-stream and is discarded on close/cancel; it is not written to SQLite. The fix adds a panel-scoped hop/time bound and an internal-leg/`skipContinue` propagation flag; it does not persist continuation content.

## 4. Constraints

- No SQL migration and no new storage engine; settings and traces are existing JSON/SQLite stores via the current DB layer.
- No credentials, OAuth tokens, API keys, `.env` contents, or full secrets in config examples, logs, planner/worker prompts, echo markers, or trace fields.
- New thresholds have safe defaults and are config/env-sourced (Constitution IV); the global 60 s planner default is not lowered for `orchestrate`.
- Fail-open: budget/continuation/echo/recovery errors degrade to worker answer, best partial answer, or the original response — never a thrown hard failure or a dropped last member (Constitution III).
