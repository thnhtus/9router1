# Data Model: Combo Exclusion Upgrade

**Date**: 2026-12-11

No schema change. All state lives in existing stores.

## ComboMemberHealth (per combo + member, persisted in KV scope `comboFairness`, key = combo name)

```text
members[model] = {
  lastSeq:   number   // fairness sequence at last touch
  ok:        number   // cumulative successes
  fail:      number   // cumulative failures
  errSeq:    number?  // sequence of the last failure (recency ordering)
  failStreak:number   // removal counter (permanent failures +1, success -1, floor 0)
  lastFailKind: string? // last failure class: credential|quota|model|network|transient
  lastDeadKind: string? // class recorded when a member was removed
  removedAt: string?  // ISO timestamp of removal
  deprecated: boolean // upstream said the model is deprecated
  lastError: string?  // last error text (<= 500 chars)
  lastErrorAt: string? // ISO timestamp
  benchFails: number  // consecutive temporary failures
  benchUntil: number? // epoch ms; member is ordered last until then
}
```

Transitions:

- **Temporary failure** (quota, transient, network, non-permanent credential): `benchFails += 1`; `benchUntil = now + min(base(kind) * 2^(benchFails-1), 1h)`; `failStreak` unchanged.
- **Permanent failure** (model-gone, deprecated, permanently revoked credential): `failStreak += 1`; if removal enabled → remove from combo, set `removedAt`, `lastDeadKind`, reset `failStreak = 0`, clear bench fields.
- **Success**: `failStreak = max(0, failStreak - 1)`; clear bench fields and last error.
- **Restore** (operator): clear all fields for the member.

## ExclusionEvent (table `jevBreakerEvents`, existing)

```text
(at, kind: bench|drop|restore|open|close, failStreak, reason: "<combo>: <model> (<class>)", until: epoch ms?)
```

## ComboStrategySettings (existing `settings` JSON, per combo name)

```text
comboStrategies[name] = { dropFails?: 0|>0, attemptTimeoutMs?, hedgeDelayMs?, ... }
```

`dropFails = 0` disables removal; any positive value enables first-permanent-failure removal.

## RequestAttemptTrace (existing `comboTraces.attempts` JSON array)

```text
[{ model, status: answered|failed|skipped, code, reason, ms, cost, tokens, kind?, assignment? }]
```

Used to measure failed-attempt time per request (FR-014).
