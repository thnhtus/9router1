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