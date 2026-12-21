# Quickstart: Universal Prompt Cache Validation

**Feature**: 038-universal-prompt-cache  
**Date**: 2026-12-18

---

## Prerequisites

- Node.js 22+ (project requirement)
- Running 9Router gateway on existing port (check `lsof -i :20128`; do **not** open a new port)
- Provider credentials configured for at least one of: Anthropic, OpenAI, Gemini, or a no-cache custom provider
- `npm test` available (Vitest)

---

## Automated Validation

```bash
# Unit tests (strategy selection, fingerprint, metrics, fail-open)
npx vitest run tests/unit/universal-prompt-cache.test.js \
  tests/unit/cache-metrics.test.js \
  tests/unit/response-cache.test.js \
  tests/unit/chatcore-response-cache.test.js

# Lint
npx eslint open-sse/services/universalPromptCache.js open-sse/services/cacheMetrics.js \
  open-sse/config/responseCacheConfig.js src/app/api/v1/cache/metrics/route.js
```

Expected: all pass, 0 lint errors.

---

## Scenario Validation (manual, against running server)

Use the existing gateway port (default `http://localhost:20128`). Replace `$KEY` with your gateway API key.

### Scenario 1 — Anthropic native caching
```bash
curl -s -D - http://localhost:20128/v1/chat/completions \
  -H "Authorization: Bearer $KEY" -H "Content-Type: application/json" \
  -d '{"model":"anthropic/claude-sonnet-4","messages":[{"role":"system","content":"You are helpful."},{"role":"user","content":"Say OK"}]}'
```
Expected: response headers include `x-cache-strategy: NATIVE`; upstream request has cache marker.

### Scenario 2 — OpenAI automatic caching
Same request with `model: "openai/gpt-4o"`. Expected: `x-cache-strategy: NATIVE` (auto, no marker).

### Scenario 3 — No-cache provider → exact response cache
Send identical deterministic non-tool request twice to a no-cache provider.
Expected: 1st `x-cache-strategy: EXACT`, `x-cache-hit: false`; 2nd `x-cache-hit: true` without upstream call.

### Scenario 4 — Prefix reuse across turns
Send multi-turn conversation with stable system + tools, appending one user message per turn.
Expected: later turns `x-cache-strategy: PREFIX` with stable `systemHash`/`toolsHash`.

### Scenario 5 — Tool calls never cached
Send request containing tool calls twice.
Expected: `x-cache-strategy` never `EXACT`/`SEMANTIC`; 2nd request is not served from cache.

### Scenario 6 — Metrics API
```bash
curl -s "http://localhost:20128/api/v1/cache/metrics?groupBy=model&window=1h" -H "Authorization: Bearer $KEY"
```
Expected: JSON with `hitCount`, `missCount`, `hitRatio`, `tokenSavings`, `costSavings`, `p99LatencyMs`.

### Scenario 7 — Invalidation on system prompt change
Send request A with system prompt S1 (populates cache), then request B with system prompt S2.
Expected: B is a miss (no stale hit); `systemHash` differs.

### Scenario 8 — Fail-open on backend failure
Stop DB / break L2 backend, send request.
Expected: request succeeds (200), warning logged, `x-cache-strategy` may be `NONE` or `NATIVE`; no 5xx from cache layer.

---

## Performance Check

- Exact cache resolution ≤ 5 ms p99.
- Fingerprint computation ≤ 50 ms p99.
- Verify via metrics `p99LatencyMs` or a micro-benchmark in `tests/unit/universal-prompt-cache.test.js` (budget assertion).

---

## References

- Strategy contract: [contracts/cache-strategy-selection.md](./contracts/cache-strategy-selection.md)
- Metrics contract: [contracts/cache-metrics-reporting.md](./contracts/cache-metrics-reporting.md)
- Data model: [data-model.md](./data-model.md)
