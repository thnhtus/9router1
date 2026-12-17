# Data Model: Combo Failover Latency Reduction

## Combo Member Health

- `failStreak`: consecutive dead failures.
- `benchUntil`: timestamp until which member is benched.
- `benchFails`: consecutive recoverable failures used for exponential bench.
- `lastError`, `lastErrorAt`: latest error details.
- `lastSuccessAt`: timestamp of last successful response.
- `removedAt`: timestamp if dropped from combo.

## Probe Candidate Set

- `comboName`
- `candidates`: list of healthy member identifiers selected for probing.
- `maxParallel`: configured maximum in-flight probes.

## Hedge Policy

- `delayMs`: delay before sending hedge request.
- `maxInFlight`: maximum concurrent requests.
- `cancelOnSuccess`: whether to cancel outstanding requests on first success.
## Implementation notes (2026-12-17)

- `getComboMemberHealth(comboName, model, now)` reads the hydrated in-memory fairness map and returns
  `{ known, benched, benchUntil, failStreak, lastSuccessAt, lastErrorAt, kind }`; it is the short-lived
  health cache used by ordering/probing (no extra storage or timers).
- Probe state is recorded on `comboTraces.attempts[i].probe` as `won | cancelled | failed`; cancelled
  probes are our own aborts and never penalize member health.
- Hedge policy is `maxInFlight` (leader + up to `maxInFlight - 1` hedges), first 2xx wins and every other
  branch is aborted and its body released.
