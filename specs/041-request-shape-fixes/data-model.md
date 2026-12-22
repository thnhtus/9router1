# Data Model: Request-Shaping Fixes for Combo Failed Rate

Feature extends the existing combo health model (`open-sse/services/combo.js` fairness store) with request-shape constraint knowledge. No new database tables; constraint store is keyed like existing prompt-limit stores.

## Entities

### `ModelShapeConstraint`

A model's known request-shape constraints, keyed by `(provider, model)`.

| Field | Type | Source | Description |
|-------|------|--------|-------------|
| `provider` | string | key part | Provider namespace |
| `model` | string | key part | Model name within provider |
| `maxTokensCap` | number \| null | catalog capability or learned from 400 | Max `max_tokens` the model accepts; `null` = unknown |
| `promptTokenLimit` | number \| null | catalog capability or learned from 400 | Max prompt tokens; `null` = unknown |
| `toolsSupported` | boolean \| null | catalog capability; `null` = unknown | Whether the model accepts `tools`/`tool_choice` |
| `source` | string \| null | `"catalog"` \| `"learned"` | Provenance of the values |
| `learnedAt` | string \| null | — | When learned from a 400 |
| `updatedAt` | string \| null | — | Last update |

### `MemberHealthState`

Per-model combo health (fail streak, bench window), keyed by model only (shared across nested combos per clarification).

| Field | Type | Description |
|-------|------|-------------|
| `model` | string | Model ID (key) |
| `failStreak` | number | Consecutive dead-model failures |
| `removedAt` | string \| null | When auto-dropped |
| `lastDeadKind` | string \| null | Kind of last dead-model error |
| `lastError` | string \| null | Last error text (truncated to 500 chars) |
| `lastErrorAt` | string \| null | When last error recorded |
| `kind` | string \| null | Last fail kind (quota/credential/transient/…) |
| `benchUntil` | number \| null | Epoch ms until which the model is benched (0/null = not benched) |
| `benchFails` | number | Consecutive failure count used for exponential bench growth |
| `lastSuccessAt` | string \| null | Last success timestamp |
| `errSeq` | number \| null | Sequence of last recorded failure (expiry via FAIR_ERR_TURNS) |
| `ok` | number | Total successes |
| `deprecated` | boolean | Deprecated model flag |

### `UsageAttempt`

One attempt (success or failure) of one request.

| Field | Type | Description |
|-------|------|-------------|
| `traceId` | string | Shared by all attempts of the same request |
| `model` | string | Model attempted |
| `status` | number | HTTP status (or 504/499 for timeout/abort synthetic failures) |
| `error` | string \| null | Error text, if any |

## Relationships

```
ModelShapeConstraint 1:1 -- keyed by --> (provider, model)
MemberHealthState   1:1 -- keyed by --> model
UsageAttempt        N:1 --> traceId (one request = many attempts, all sharing traceId)
```

## Validation Rules

- `ModelShapeConstraint` key MUST be `(provider, model)` (normalized).
- `maxTokensCap` and `promptTokenLimit` MUST be positive integers or null.
- `toolsSupported` MUST be boolean or null.
- `MemberHealthState.model` MUST be a model ID present in the combo (or a known model).
- `benchUntil` is epoch ms; `null`/`0` = not benched.
- All `traceId`s MUST be identical for the attempts of one request (SC-004).

## State Transitions (per request lifecycle)

```
request arrives (with estimated prompt tokens, per-model shape constraints)
  → for each candidate model (ordered):
      if constraint violated (max_tokens > cap, tools unsupported & request has tools, prompt tokens > limit):
          skip/demote model (no attempt recorded for it)
      else:
          dispatch attempt with normalized body
          on success: record UsageAttempt (traceId), clear constraint violations for model
          on request-scoped 4xx: record UsageAttempt, do NOT touch MemberHealthState
          on quota/credential/transient: markComboMember failure (kind-specific bench window)
on all models skipped or all attempts failed:
  → return first request-scoped failure (if any) else 503-style unavailable envelope
```

## Lifecycle Scenarios

### LS-01: happy path with shape violations
1. Combo [A, B]; A has `max_tokensCap = 1000`, request has `max_tokens = 4000`; B has no constraints.
2. A skipped (constraint violated) → no attempt for A.
3. B dispatched with original `max_tokens = 4000` (B has no cap).

### LS-02: tools stripped for unsupported model
1. Request contains tools; model B has `toolsSupported = false`.
2. B's attempt has tools stripped; request still dispatched; other models keep tools.

### LS-03: request-scoped 4xx does not touch health
1. Model A returns 400 "unsupported param"; model B returns 200.
2. A: UsageAttempt recorded (status 400), MemberHealthState for A unchanged.
