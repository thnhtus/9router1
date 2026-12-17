# Research: Plan-Execute Combo Latency & Continuation Reliability

**Feature**: `035-plan-execute-latency` | **Date**: 2026-12-16 | **Spec**: [spec.md](./spec.md) | **Plan**: [plan.md](./plan.md)

Live deep-dive on the running 9Router instance (dev gateway `127.0.0.1:20128`, SQLite `~/.9router-dev/db/data.sqlite`, read-only queries; API key loaded from `apiKeys` without printing). All times UTC. This document preserves the evidence behind plan.md.

## 1. Measured evidence

### 1.1 Single worst-case request (non-streaming, small cap)

- Request: `POST /v1/chat/completions`, model `auto`, unique nonce `t179741204923001`, `max_tokens=60`, `stream=false`, `Cache-Control: no-cache`.
- Result: `http=200`, `total=141.114 s`, `ttfb=141.114 s`, connect ~0.9 ms. Final served model `commandcode/deepseek/deepseek-v4.1-flash`; content `PONG t179PONG ref t179741204923001.`; usage prompt 22984 / completion 132 / cached 7424.
- `comboTraces` for that nonce window showed **two full `auto` plan-execute cycles**, each `brain` planner 504 timeout at exactly ~60001 ms then `worker` answered:
  - Cycle A: `auto` 09:07:29.556 → 09:08:40.852 (71.3 s); `brain failed 504 timeout ms=60001` at 09:07:29; `worker answered ms=11295` at 09:08:29.
  - Cycle B: `auto` 09:08:40.933 → 09:09:50.141 (69.2 s); `brain failed 504 timeout ms=60001` at 09:08:40; `worker answered ms=9207` at 09:09:40.
- 29 `requestDetails` rows carried the nonce. Brain planner calls (`You are the BRAIN (architect & planner)...`) and many continuation legs (`Your previous reply was cut off by the output limit. Continue exactly where it stopped...`, roles `user>assistant>user`). Slow legs: `cmc/recursive/flint-v1.1:free` TTFT/total 20.9–34.1 s (one 125.4 s client-aborted `499`); deepseek planner/continuation 1.6–4.8 s and some 15.8–47.7 s; fast errors from `glyph-cluster` (~105 ms), `beam-contributor` (~1.2 s), `vertex gemini-3.1-pro` (~3.2 s). Worker failover errors included `github 429 utility rate limit`, `zro 402 free usage`, `vertex-ai-express 403 billing disabled`, `runcrate 503 free requests off`, `cloudflare 429 daily free neurons exhausted`, `xkiro`/`bzl` free quota.

### 1.2 Clean streaming benchmark (`max_tokens=400`, unique nonce per call, 09:37–09:43)

Script pattern: `/tmp/bench-auto.sh` (key from `apiKeys`, `--data-binary` JSON body, `stream:true`, `-w` http/total/ttfb).

| Target | Runs (s) | Notes |
|---|---|---|
| `cmc/deepseek/deepseek-v4.1-flash` direct | 16.1 / 67.4 / 64.2 | TTFB ≈ total; raw free upstream congested even with no combo |
| combo `worker` | 4.6 / 2.0 | served deepseek; smart router + bench/failover healthy |
| combo `auto` | 63.5 / 44.5 / 74.6 | planner-dominated; auto#1 served `gemini-3-flash` |

Trace timings 09:41–09:44 (`auto` plan-execute brain attempt / worker / total):

```text
brain 5.3s answered ; worker 1.4s ; auto 6.8s
brain 38s  answered ; worker 1.4s ; auto 39.4s
brain 3s   answered ; worker 1.9s ; auto 5.0s
brain 60s  504 timeout ; worker 8.4s ; auto 68.4s
brain 2.9s answered ; worker 3.1s ; auto 6.0s
brain 60s  504 timeout ; worker 37.7s ; auto 97.7s
```

Nested `brain` smart combo deepseek member durations in the same window: 5.0 / 18.2 / 2.7 / 17.6 / 2.4 / 15.3 s.

### 1.3 Internal-echo observation

`auto` run #1 (09:41, served `gemini-3-flash`) returned HTTP 200 content containing `OK. bench-auto-1-... received.\n\nskipped: none\nadd when: never` — internal routing/selection-style text delivered to the client rather than only the requested one-sentence answer. Existing `detectWallNotice`/`peekStreamForContent` echo classification did not block it.

## 2. Configuration state (settings JSON, read-only)

- Global `comboStrategy = round-robin`; `autoContinueOnLength` unset (continuation defaults enabled).
- `comboStrategies.auto = { "fallbackStrategy": "plan-execute", "judgeModel": "brain" }` — no `orchestrateTuning`, no `attemptTimeoutMs`, no `hedgeDelayMs`, no `midStreamRecovery`.
- `comboStrategies.worker` and `comboStrategies.brain` = `{ "fallbackStrategy": "smart", "routerModel": "typesafe/jev-latest", "shuffle": true }`.
- Other strategies present: `zz-t033-rank=orchestrate`; `worker/brain=smart`; `auto=plan-execute`.
- `ORCHESTRATE_DEFAULTS` (`open-sse/services/combo.js:2029`): `maxSubtasks 6`, `plannerTimeoutMs 60000`, `workerTimeoutMs 120000`, `reviewRounds 0`, `maxTokens 0`.

## 3. Code map and mechanisms

- Plan-execute handler: `handlePlanExecuteChat` (`combo.js:2437`). Planner default `brain` (`:2440`); non-planner members become workers with `workerOrder` preferring `worker` (`~2450`); continuation/tool turns skip planning via `isFreshUserTurn` gate (`:2481`, def `:1815`); planner timeout read `tuning.plannerTimeoutMs || ORCHESTRATE_DEFAULTS.plannerTimeoutMs` (`:2486-2488`); planner runs non-streaming with `withTimeout(..., plannerTimeoutMs)` and on failure logs `brain failed (...) falling back to worker` then `callWorkers`.
- Planner body: `const { tools, tool_choice, stream_options, ...rest } = body; const base = { ...rest, stream:false }` — `max_tokens` from the client is retained; `planBody = appendUserTurn(base, buildBrainPlanPrompt())`.
- Resilience parity gap: `chat.js:374-378` passes `signal`, `attemptTimeoutMs`, `hedgeDelayMs`, `midStreamRecovery` for all strategies; `handleOrchestrateChat` (`combo.js:2185`) and `handleFusionChat` (`:1848`) accept them, but the `handlePlanExecuteChat` signature (`:2437`) does not.
- Continuation: `continueOnLength` (`lengthContinuation.js:234`), `MAX_HOPS = COMBO_CONTINUE_MAX_HOPS ?? 4` (`:11`), `buildContBody` appends assistant partial + `CONTINUE_PROMPT` (`:201`, prompt `:12`), `nextLeg` rotates `models[(from + hops + attempt) % models.length]` with `maxAttempts = models.length > 1 ? models.length - 1 : 1` and requires an SSE `text/event-stream` ok candidate. Combo streaming/JSON call sites: `combo.js:1417` and `:1377`.
- Outer chat continuation: `contOpts = { body, models:[modelStr], from:0, handleSingleModel: (b,m)=>handleSingleModelChat(b,m,clientRawRequest,request,apiKey,requestedModel,{ skipContinue:true }) }` (`chat.js:863-873`). Combo-internal callbacks at `chat.js:357` (dispatch multi) and `chat.js:617` (`handleComboChat` `withCapacityAdapterStripping`) call `handleSingleModelChat(...)` with five arguments, so `skipContinue` defaults `false` for those legs — the suspected re-entry path for the second plan-execute cycle. Exact outer trigger remains unconfirmed from DB traces; runtime `PLAN-EXECUTE`/`COMBO` logs are required. FR-004/SC-002 bound and regression-test single-cycle behavior; if a specific outer retry is later proven, a narrow follow-up may be needed.

## 4. Alternatives considered

1. **Switch `auto` fully to `smart`** (like `worker`). Immediate ~3 s responses and reuses Jev/bench/hedging, but removes multi-step plan-execute quality for hard tasks. Kept as a documented operational option (config A2), not the default code outcome.
2. **Lower the global 60 s planner default.** Rejected: also changes `orchestrate`. Use per-combo `comboStrategies.auto.orchestrateTuning.plannerTimeoutMs` and/or a simple-turn fast path.
3. **Lower `COMBO_CONTINUE_MAX_HOPS` globally.** Coarse; affects every combo and can truncate legitimate long answers. Replaced by per-panel/per-turn continuation bounds and a planner-specific output budget.
4. **Rewrite the combo router / planner.** Rejected: existing fail-open, worker fallback, smart routing, bench, hedging, and continuation hooks already cover the needed behavior; targeted changes are lower risk and preserve 034.

## 5. Open unknowns

- Exact outer trigger of the second full plan-execute cycle in the 141 s request (suspected `skipContinue=false` combo-callback re-entry, but not proven without runtime server logs).
- Whether the free-pool congestion/quota state at measurement time was transient; re-measure during implementation and report before/after on port 20128.

## Follow-up implementation outcome (2026-12-17)

- Planner budget (FR-001) was already delivered; this pass added the opt-in fast path, planner
  timeout/failure tracing, resilience-arg parity, panel-scoped continuation bounds (`maxAddedMs`, symbol
  `PANEL_CONTINUATION`), and internal-echo classification (`detectInternalEchoMarker`).
- The `skipContinue` re-entry hypothesis remains **unproven**: combo members return from `chat.js` before
  the provider-only `continueOnLength` path, and continuation turns are non-fresh so they skip the
  planner. Forcing `skipContinue` at the combo callbacks would disable legitimate provider answer
  continuation. `cycleCount`/`corr` tracing is now in place to locate any real outer retry before a
  narrow fix (T013/T014 stay open).
- `continuationHops` is not yet exposed because `lengthContinuation.js` has no combo-trace handle; planner
  continuation hops are reserved as `plannerContinuationHops` (currently 0).

## Final pass outcome (2026-12-17 evening)

T005 is now complete (`onHops` → `continuationHops`, `plannerContinuationHops`). T013/T014 were resolved
without the unsafe `skipContinue` threading: a WeakSet of executed request bodies skips planning only on
a same-object re-dispatch (`entry=reentry-skipped`), while client retries with a new body plan normally.
Config lever applied via settings API and live-verified after rebuilding/restarting the existing server
(port 20128) — see quickstart.md §5.
