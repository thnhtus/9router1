# Quickstart: verifying cache-aware routing

**Feature**: 031-provider-cache-aware-routing

## Prerequisites

- The app runs locally (`npm run dev` or the packaged app).
- Provider connections with real keys for at least: one Claude-format provider, one OpenAI-format caching provider, one non-caching provider, and `commandcode`.
- The dev server port already in use: reuse it, do not start a second one.

## 1. Capability visibility (User Story 1)

1. Open Dashboard → Providers → a provider → models card.
2. Expect a badge per model: `Caching · auto` (e.g. Claude models), `Caching · on request` (DashScope-backed), `No caching` (documented non-caching), `Unknown` (everything unverified).
3. Switch provider; the badge follows the provider's capability record.

## 2. Request-side marking (User Story 2)

For each provider, send a two-turn request with a long identical system prompt and inspect the outgoing body (enable debug logging):

- `marker: "anthropic-ephemeral"` → `cache_control` present on system/tool tail, never more than the limit.
- `marker: "cache-key"` → `prompt_cache_key` present and stable across turns.
- `support: "no"` → no `cache_control` / no gateway-added `prompt_cache_key`.
- `support: "unknown"` → exactly the markers the client sent, nothing added.
- Client sends 4 markers on a 4-marker provider → gateway adds none.

## 3. Usage recording (User Story 3)

1. Send a cached request twice (second turn must hit the upstream cache).
2. Open Dashboard → Usage → the request → details: `CACHE ↻<read> +<creation>` line matches the provider's reported numbers.
3. Cache tab: the upstream prompt-cache series shows the tokens; a response served by 9Router's own response cache appears under the response-cache series, not mixed in.

## 4. Policy overrides (User Story 4)

1. Response Cache card → turn Auto Prompt Cache off → no provider gets markers.
2. Turn it back on, set a per-provider override to off → only that provider loses markers.
3. Clear overrides → behaviour returns to the global toggle.

## Automated checks

```bash
npx vitest run tests/unit/cache-capability.test.js tests/unit/cache-anchor-policy.test.js tests/unit/cache-usage-generic.test.js
npx vitest run tests/unit/prompt-cache-stability.test.js tests/unit/alicode-cache-control-2069.test.js tests/unit/defer-loading-cache-control.test.js
npx vitest run tests/unit/usage-concern.test.js tests/unit/extract-usage-cache-shapes.test.js tests/unit/cached-token-usage.test.js
npx tsc --noEmit
npx eslint open-sse/providers open-sse/translator open-sse/config
```
