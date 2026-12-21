# Contract: Cache Metrics Reporting

**Module**: `open-sse/services/cacheMetrics.js` + `src/app/api/v1/cache/metrics/route.js`  
**Feature**: 038-universal-prompt-cache  
**Date**: 2026-12-18

---

## Engine Interface

```js
/**
 * Record a cache event. Non-blocking, fail-open.
 * @param {CacheMetricEvent} event
 */
export function recordCacheMetric(event)

/**
 * Aggregate metrics over a time window.
 * @param {object} opts
 * @param {'model'|'provider'|'strategy'} opts.groupBy
 * @param {'1h'|'24h'|'7d'} opts.window
 * @returns {CacheMetrics[]}
 */
export function aggregateCacheMetrics(opts)

/**
 * Reset in-memory metrics (test helper / operator action).
 */
export function resetCacheMetrics()
```

### CacheMetricEvent

```js
{
  provider: string,
  model: string,
  strategy: 'NATIVE' | 'EXACT' | 'PREFIX' | 'SEMANTIC' | 'NONE',
  hit: boolean,
  tokenSavings?: number,    // tokens saved (0 on miss)
  costSavings?: number,     // USD saved (0 on miss)
  latencyMs: number,        // cache resolution latency
  timestamp: number         // epoch ms (defaults to Date.now())
}
```

---

## HTTP API Contract

**Endpoint**: `GET /api/v1/cache/metrics`

**Query parameters**:

| Param | Values | Default | Description |
|-------|--------|---------|-------------|
| `groupBy` | `model` \| `provider` \| `strategy` | `model` | Aggregation dimension |
| `window` | `1h` \| `24h` \| `7d` | `1h` | Rolling time window |

**Response** `200 OK`:

```json
{
  "groupBy": "model",
  "window": "1h",
  "generatedAt": 1734518400000,
  "metrics": [
    {
      "provider": "anthropic",
      "model": "claude-sonnet-4",
      "strategy": "NATIVE",
      "hitCount": 120,
      "missCount": 30,
      "hitRatio": 0.8,
      "tokenSavings": 450000,
      "costSavings": 1.35,
      "p99LatencyMs": 1.8,
      "windowStart": 1734514800000,
      "windowEnd": 1734518400000
    }
  ]
}
```

**Errors**:
- Invalid `groupBy`/`window` → `400 { error: "invalid_query_param" }`
- Internal error → `500 { error: "metrics_unavailable" }`

---

## Failure Semantics

- `recordCacheMetric` MUST NOT throw; catches and logs warning.
- Dashboard API failure → UI shows last-known values or empty state, never crashes.
- Metrics are best-effort: lost events do not affect request serving.

---

## Contract Tests

- `tests/unit/cache-metrics.test.js`:
  - Record hit + miss → aggregates correctly
  - `groupBy=provider` aggregates across models
  - `window` filtering excludes old events
  - `resetCacheMetrics()` clears state
  - Non-throwing on malformed event
