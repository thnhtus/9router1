# Internal Behavior Contract

No new HTTP API or settings key is introduced. This contract covers engine behavior in `open-sse/services/combo.js`.

## 1. Group fallback injection (`handleComboChat`)

For every member failure that advances to the next member — HTTP transient `!ok`, request-scoped 4xx, timeout (thrown **or** the in-try peek/deadline/aborted-stream paths that close with no bytes), transport/peek reconstruction exception, zero-content 2xx JSON, and empty-generation SSE fallthrough — the loop calls `injectGroupFallback(i, modelStr, rotatedModels, trace, log)` before continuing. Echo/safety blocks and quota/account walls are intentionally excluded.
- When `modelGrouping.enabled !== false`, resolve a peer via the existing fail-open `resolveFallback` (`trace=null`).
- Peer already tried at/before `i`: do not reuse. Peer already the natural next (`i+1`): no mutation. Peer queued later at index `j > i+1` (the common in-combo case, e.g. `[A, C, B]` with B equivalent to A): **swap** `rotatedModels[i+1]` ↔ `rotatedModels[j]` to promote the peer; this keeps array length and queues every model exactly once (the displaced member moves to the peer's old slot). A peer resolved from outside the rotation (`indexOf === -1`, currently unreachable) is injected into `i+1` defensively.
- If `trace.note` is a function, record the single `{ groupFallback: { from, to, reason } }` on attempt index `i`; otherwise still promote without a note. `resolveFallback` is called with `trace=null` so it never emits its own note.
- Any resolver/guard error fails open: the original rotation and natural failover order are preserved.
- Client abort: return 499 response, no injection, no model call, no health penalty.

## 2. Orchestrate role filtering (`handleOrchestrateChat`)

- Auto planner (no explicit `plannerModel`): candidate pool = planning role filter (reasoning + context ≥128000). If non-empty, existing ranker picks within that pool; to make the ranker honor the pool, `buildOrchestrateAssigner`'s `pickPlanner` accepts an optional pool override (`pickPlanner(pool?)`); if ranker returns null/empty, first planning candidate is used. If filter empty/errors, existing behavior is kept.
- Worker pool: non-planner members filtered by execute role (tools + context ≥64000). If non-empty, it replaces workers everywhere (planner prompt, assignment, fan-out, failover/retry). If empty/errors, original non-planner pool is used.
- Explicit planner and explicit worker configuration are never overridden.
- Trace note `{ roleFilter: { role, inputCount, outputCount, excluded } }` best-effort on attempt 0 when trace exists.

## 3. Trace note shapes

- `groupFallback`: `{ from: string, to: string, reason: "same-group" | "similar-group" }`
- `roleFilter`: `{ role: string, inputCount: number, outputCount: number, excluded: string[] }`

> **Naming & single ownership (spec 040)**: the low-level `modelGroups` resolver emits legacy **kebab-case** event names (`group-fallback`, `role-filter`) when called with a trace. The combo/orchestration loop calls it with `trace=null` and owns the **camelCase** combo trace records `groupFallback` and `roleFilter`; do not emit both for the same decision. `groupFallback` is owned by `injectGroupFallback` on the failed attempt index. `roleFilter`/`planningFilter` metadata is computed once in `handleOrchestrateChat` and attached to orchestrate attempt 0; plan-execute does not attach a second `roleFilter` record (T026 is best-effort only where orchestrate has not already attached it).

## 4. Explicit role passing (FR-011/FR-012)

- Role is passed as an internal, explicit parameter per phase (`planning` / `execute` / `tool-calling`) — never read from a top-level `role` field of the request body.
- Client-supplied `role` (top-level) is ignored for routing and must not be serialized into the upstream provider payload.
- `plan-execute` and `orchestrate` use the same fail-open role-filter helper (`filterPoolForRole`) and share the same empty/error fallback behavior.
- `raceSmartChoice` in `open-sse/services/systemoneRouter.js` must not read `body.role`: refactor to accept an explicit role argument (or remove if uncalled).
