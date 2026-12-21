# Data Model: Complete Model Grouping Wiring

## Entities

### ComboMemberAttempt
- `model` (string): full model id being tried
- `index` (number): position in `rotatedModels` (0-based)
- `outcome` (enum): `success | http-error | request-scoped-4xx | timeout | transport-exception | client-abort`
- `status` (number | null): HTTP status when available
- `kind` (string | null): error kind from `checkFallbackError` (e.g. quota, model, transient)
- `groupFallbackInjected` (boolean): whether a peer was injected after this attempt

### FallbackDecision
- `from` (string): failed model id
- `to` (string | null): chosen peer model id (null = no-equivalent-peer)
- `fromGroup` (string): source `groupKey`
- `toGroup` (string | null): target `groupKey`
- `reason` (enum): `same-group | similar-group | any-available | no-equivalent-peer`
- `score` (number): similarity score 0–100

### RoleFilterResult
- `role` (string): `planning | execute | tool-calling`
- `input` (string[]): model ids before filter
- `output` (string[]): model ids after filter
- `excluded` (string[]): model ids removed
- `fallbackToOriginal` (boolean): true if filter result empty/error

## State transitions (combo member attempt)

```
trying → (success) → answered
trying → (HTTP error/request-scoped/timeout/exception) → failed → (injectGroupFallback) → next trying
trying → (client abort) → finished(499)  [no injection, no penalty]
```

## Invariants
- `rotatedModels.length` never changes during injection (index trace integrity).
- Injected peer MUST NOT already appear in `rotatedModels[0..i]` or `rotatedModels[i+1..]`.
- Role-filtered pool MUST be non-empty to replace original; otherwise original retained.
- Explicit planner/worker config MUST NOT be overridden by role filter.
- `modelGrouping.enabled === false` ⇒ no injection, no filtering (original behavior).
