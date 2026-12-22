# Quickstart: Request-Shaping Fixes for Combo Failed Rate

## Prerequisites

- 9router dev server running on port 20128 (already running; do not start a new port)
- Existing combos (e.g. `worker`, `brain`, `council`, `auto = [worker, brain, council]`)
- For live scenarios: one provider/model with known capability metadata (tools support, max_tokens cap, prompt limit)

## Verify: Unit Tests (mock capability table)

```bash
cd tests && npx vitest run unit/requestShapeNormalization.test.js
```

Expected: all pass. Check:
- Model A with `max_tokensCap = 1000` + request `max_tokens = 4000` → A's attempt has `max_tokens ≤ 1000`; no 400 from cap.
- Model B with `toolsSupported = false` + request containing tools → B's attempt has no tools; B not skipped/demoted.
- Model C with `promptTokenLimit = 12288` + request estimating ~38000 tokens → C skipped, no attempt for C.
- Model A returns request-scoped 400 (e.g. "unsupported param") + model B ok → A's MemberHealthState unchanged (no failStreak/bench).
- Request with one 429 attempt then success → all UsageAttempt rows share the same traceId; dashboard shows request success with 1 failed attempt.

## Verify: Live — combo auto

1. Trigger a chat via the `auto` combo with a large prompt (more tokens than the smallest free model allows).
2. Check the request succeeds via a model with a larger prompt limit; the small-limit model produces no attempt rows in usageHistory/requestDetails for that request.
3. Trigger a request containing tools; check attempts: models without tool support log attempts with tools stripped (or are skipped), other models receive tools.
4. Check traceId: all attempts of one request share the same traceId in usageHistory/requestDetails.

Expected: fewer failed attempts caused by request shape violations; no request-scoped 400 due to shape mismatch; request-scoped 400 still returned to client only when all models reject.

## Notes

- Request-scoped 4xx behavior (no member health penalty) is specified in `specs/041-request-shape-fixes/spec.md` (FR-007, User Story 1 scenario 5).
- Constraint store keying: `(provider, model)` (see `data-model.md`).
