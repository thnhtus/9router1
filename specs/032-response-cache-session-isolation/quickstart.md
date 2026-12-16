# Quickstart: Response Cache Session & Model Isolation

**Feature**: 032-response-cache-session-isolation

Validation guide for the planned behavior. Details: [plan.md](./plan.md), [data-model.md](./data-model.md), [contracts/cache-hit-headers.md](./contracts/cache-hit-headers.md).

## Prerequisites

- Repo deps installed (`node_modules` present).
- A 9Router instance reachable at `http://127.0.0.1:20128` (the running dev instance; do not start a second one on another port).
- Response cache enabled with a sharing scope (`global`) for the regression scenario, then switched back.

## 1. Unit-level proof (Vitest)

```bash
npx vitest run tests/unit/response-cache.test.js tests/unit/response-cache-semantic-safety.test.js tests/unit/chatcore-response-cache.test.js
```

Expected:
- Cross-session collision case fails before the change and passes after: two calls with identical prompts but different session ids each reach the upstream mock (2 calls).
- Same-session repeat still hits (1 upstream call).
- Semantic case: cached answer for model X / system prompt A is not served to model Y or system prompt B, in `global` scope.
- Scope change case: entry written under `global` is not served after switching to `per-identity`.

## 2. Live check against the running gateway

Send a chat completion twice with a fixed session header and compare:

```bash
curl -s -D - http://127.0.0.1:20128/v1/chat/completions \
  -H 'content-type: application/json' \
  -H 'x-session-id: manual-session-A' \
  -d '{"model":"<provider>/<model>","stream":false,"messages":[{"role":"user","content":"cache isolation probe"}]}'
```

Expected:
1. Same request, same session header ⇒ second call has `x-9router-cache: hit`, and the hit headers include `x-9router-cache-model` / `x-9router-cache-provider`.
2. Same request, header changed to `manual-session-B` ⇒ `x-9router-cache: miss` and a fresh upstream answer.
3. With `x-9router-cache-bypass: 1` ⇒ `x-9router-cache: bypass`, never a hit.

## 3. Scope change check

1. In the dashboard (`/dashboard/usage?tab=cache`) or via `PATCH /api/response-cache`, set scope to `global`; make a request and note its key hit.
2. Switch scope to `per-identity`; repeat the identical request.
3. Expected: `x-9router-cache: miss` (old-scope entry not served). Switching back to `global` also misses, because the key is scope-versioned.

## 4. Dashboard warning

Open the cache tab and select `Global`: a warning about shared entries across accounts and models must appear under the selector. `Per Identity` remains the default.

## Done when

- All three sections behave as expected.
- Existing cache unit suites pass without changes to single-session expectations.
