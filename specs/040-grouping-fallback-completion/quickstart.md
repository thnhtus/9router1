# Quickstart: Complete Model Grouping Wiring

## Prerequisites
- Repo root: `/Users/thanhtu1/persona/9router1`
- 9router instance already running on port **20128** (do not start another port)
- Node ≥22.5; tests via `npx vitest run`.

## 1. Unit tests (targeted)

```bash
npx vitest run tests/unit/combo-*.test.js tests/unit/modelGroups*.test.js tests/unit/smartAutoPool-role.test.js
```

Expected: all pass (327+ tests; 1 pre-existing skipped).

## 2. Lint changed files

```bash
npx eslint open-sse/services/combo.js tests/unit/combo-*.test.js
```

Expected: exit 0.

## 3. Regression scenarios (covered by unit tests / manual live)

### Scenario A — Timeout injects same-group peer
1. Combo `[A, C, B]` where A times out and B shares A's group key.
2. Trigger request through `/v1/chat/completions` with that combo.
3. Expected: second attempt is B; trace attempt A has `groupFallback` note.

### Scenario B — Request-scoped 4xx injects same-group peer
1. Combo `[A, C, B]` where A returns a 400 request-scoped error and B is same-group.
2. Expected: B is tried before C; trace has `groupFallback`.

### Scenario C — Transport exception
1. Combo `[A, C, B]` where A throws a network error.
2. Expected: B injected; request continues.

### Scenario D — Client abort
1. Abort the client request while A is in flight.
2. Expected: 499, no peer injected, no health penalty.

### Scenario E — Grouping disabled
1. `PATCH /api/settings { "modelGrouping": { "enabled": false } }` (auth required).
2. Trigger A failure.
3. Expected: original order preserved; no `groupFallback` note.

### Scenario F — Orchestrate role filter
1. Orchestrate combo with members: planner candidate (reasoning+context≥128k), tools-only worker, weak no-tools model.
2. Expected: planner from planning pool; worker pool excludes no-tools model; planner excluded from workers; trace has `roleFilter` note.

### Scenario G — Explicit planner
1. Orchestrate combo with explicit `plannerModel` set in combo strategy settings.
2. Expected: explicit planner used; no override.

## 4. Live sanity (existing :20128)

```bash
curl -s -o /dev/null -w 'health %{http_code}\n' http://127.0.0.1:20128/api/health
```

Expected: 200. (Auth-required APIs use the CLI token / dashboard session as usual.)

### Scenario H — Role is explicit, not read from request body
1. Send request with top-level `role: "planning"` (client-controlled) to a plan-execute/orchestrate combo.
2. Expected: routing ignores the client `role`; planner/worker selection determined by phase; no error.

### Scenario I — No internal `role` leaked upstream
1. Inspect outgoing provider payload for a plan-execute/orchestrate request.
2. Expected: no top-level `role` field in the serialized upstream body.
