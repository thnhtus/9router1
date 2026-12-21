# Internal Behavior Contract

No new HTTP API or settings key is introduced. This contract covers engine behavior in `open-sse/services/combo.js`.

## 1. Group fallback injection (`handleComboChat`)

For every member failure that advances to the next member (HTTP error response, request-scoped 4xx, timeout, transport exception):
- When `modelGrouping.enabled !== false`, attempt to resolve a peer via the existing model-grouping resolver.
- If a peer is found and is not already tried/queued, replace `rotatedModels[i+1]` in place (array length unchanged).
- If `trace.note` exists, record `{ groupFallback: { from, to, reason } }` on the failed attempt index `i` (single owner of this note; `resolveFallback` is called with trace=null).
- If `trace` is absent/unusable, still inject; no note is recorded.
- Client abort: return 499 response, no injection, no health penalty.

## 2. Orchestrate role filtering (`handleOrchestrateChat`)

- Auto planner (no explicit `plannerModel`): candidate pool = planning role filter (reasoning + context ≥128000). If non-empty, existing ranker picks within that pool; to make the ranker honor the pool, `buildOrchestrateAssigner`'s `pickPlanner` accepts an optional pool override (`pickPlanner(pool?)`); if ranker returns null/empty, first planning candidate is used. If filter empty/errors, existing behavior is kept.
- Worker pool: non-planner members filtered by execute role (tools + context ≥64000). If non-empty, it replaces workers everywhere (planner prompt, assignment, fan-out, failover/retry). If empty/errors, original non-planner pool is used.
- Explicit planner and explicit worker configuration are never overridden.
- Trace note `{ roleFilter: { role, inputCount, outputCount, excluded } }` best-effort on attempt 0 when trace exists.

## 3. Trace note shapes

- `groupFallback`: `{ from: string, to: string, reason: "same-group" | "similar-group" }`
- `roleFilter`: `{ role: string, inputCount: number, outputCount: number, excluded: string[] }`

## 4. Explicit role passing (FR-011/FR-012)

- Role is passed as an internal, explicit parameter per phase (`planning` / `execute` / `tool-calling`) — never read from a top-level `role` field of the request body.
- Client-supplied `role` (top-level) is ignored for routing and must not be serialized into the upstream provider payload.
- `plan-execute` and `orchestrate` use the same fail-open role-filter helper (`filterPoolForRole`) and share the same empty/error fallback behavior.
- `raceSmartChoice` in `open-sse/services/systemoneRouter.js` must not read `body.role`: refactor to accept an explicit role argument (or remove if uncalled).
