# Data Model: Plan-Execute Combo Latency & Continuation Reliability

**Feature**: `035-plan-execute-latency` | **Date**: 2026-12-16 | **Spec**: [spec.md](./spec.md) | **Plan**: [plan.md](./plan.md)

No SQL schema migration is expected. Configuration lives in the existing `settings.comboStrategies` JSON; traces live in existing JSON columns (`comboTraces.attempts`, `requestDetails.data`). Continuation state is in-memory stream state only. Secrets/API keys are never added to any new field, log, planner prompt, or trace.

## 1. Orchestration Budget (config, per combo)

Stored under `settings.comboStrategies.<comboName>` (for this feature: `auto`). Existing keys: `fallbackStrategy`, `judgeModel`, `plannerModel`, `routerModel`, `shuffle`, `attemptTimeoutMs`, `hedgeDelayMs`, `midStreamRecovery`, `dropFails`, `orchestrateTuning`, `fusionTuning`.

| Key | Type | Default | Status / source |
|---|---|---|---|
| `orchestrateTuning.plannerTimeoutMs` | number (ms) | `60000` (`ORCHESTRATE_DEFAULTS.plannerTimeoutMs`, `combo.js:2031`) | **Existing read path** for plan-execute via `chat.js:368/587` ternary → `tuning` → `combo.js:2486`. Set `auto` to ~12000–15000. |
| `orchestrateTuning.plannerMaxTokens` | number (output tokens) | proposed safe default ~1024–2048 | **New (code change, FR-001).** Planner currently inherits the client `max_tokens`; this gives the planner panel its own sufficient budget. |
| `fastPath.enabled` | boolean | `false` until tuned | **New (FR-003).** Skip/tightly-bound planning for simple fresh turns. |
| `fastPath.maxInputChars` | number | conservative default TBD in implementation | **New.** Short/no-tools turn heuristic; complements existing `isFreshUserTurn` (`combo.js:1815`) and `getTaskLevel` (`combo.js:40`). |
| `fastPath.requireNoTools` | boolean | `true` | **New.** Only fast-path turns without client tools. |
| `fastPath.maxTaskLevel` | number (L1–L4) | low level only | **New.** Uses existing heuristic level signal (`SMART_SIGNAL`, `combo.js:948`). |
| `continuation.panelMaxHops` | number (legs) | proposed `1–2` for planner panels | **New (FR-005).** Answer continuation keeps the global/env default; planner panels are bounded separately. Global env `COMBO_CONTINUE_MAX_HOPS` already exists (`lengthContinuation.js:11`, default `4`). |
| `continuation.maxAddedMs` | number (ms) | proposed bounded value | **New (FR-005).** Wall-clock cap across continuation legs for a panel/turn. |
| `echo.blockMarkers` | string[] | built-in conservative markers | **New (FR-007).** Internal wrappers/fragments such as `[EXECUTION PLAN FROM BRAIN]`, `You are the BRAIN`, selection fragments (`skipped: none`, `add when:`). Config/constant sourced; fail-open on filter error. |

Target example (illustrative; only `plannerTimeoutMs` is honored by current code — the rest are the target contract implemented by plan.md workstreams): see [`contracts/orchestrate-tuning.target.example.json`](./contracts/orchestrate-tuning.target.example.json).

## 2. Request Orchestration Trace (existing JSON, additive optional fields)

`comboTraces` row (already written by `startComboTrace` / `trace.run`):

- Existing: `id`, `combo`, `strategy` (`plan-execute` / `smart` / …), `startedAt`, `endedAt`, `status` (`answered` / `failed`), `cost`, `attempts[]`.
- `attempts[]` existing: `{ model, status, code, reason, ms, cost, tokens:{in,out}, assignment, at, kind }`.
- Additive optional fields for FR-004/FR-008/SC-002 (all inside existing JSON, no migration):
  - `cycleCount` (number) — full plan-execute cycles for one client turn/correlation id; target ≤ 1 unless explicit client retry.
  - `planner: { model, status, budgetMs, ms, outputBudgetTokens, truncated, continuationHops }`.
  - `continuationHops` (number), `continuationLegs[]` (model + ms + reason).
  - `workerFallbacks[]` (already derivable from attempts; kept consistent).
  - `echoBlocked` (boolean) + `echoMarker` (matched marker class only, never the full internal prompt/secret).
  - `correlationId` / client nonce (the unique request marker already used in messages; do not store API keys).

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
