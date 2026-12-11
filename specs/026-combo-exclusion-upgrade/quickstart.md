# Quickstart: Verify Combo Exclusion Upgrade

**Date**: 2026-12-11

## Unit tests (from repo root)

```bash
cd tests && npx vitest run unit/combo-autodrop.test.js unit/combo-backup-bench.test.js unit/combo-exclusion-upgrade.test.js
```

## Lint

```bash
npx eslint open-sse/services/combo.js tests/unit/combo-exclusion-upgrade.test.js
```

## Live check (existing instance on :20128, do not start a new one)

```bash
# 1. health snapshot
TOKEN=$(python3 -c "import hashlib,pathlib;h=pathlib.Path.home();m=(h/'.9router-dev/machine-id').read_text().strip();s=(h/'.9router-dev/auth/cli-secret').read_text().strip();print(hashlib.sha256((m+'9r-cli-auth'+s).encode()).hexdigest()[:16])")
curl -s -H "x-9r-cli-token: $TOKEN" http://localhost:20128/api/combos | python3 -m json.tool | head -50

# 2. watch bench/drop/restore audit events
sqlite3 ~/.9router-dev/db/data.sqlite "select at,kind,failStreak,substr(reason,1,80) from jevBreakerEvents order by id desc limit 20;"

# 3. verify a removed member can be restored
curl -s -X POST -H "x-9r-cli-token: $TOKEN" -H 'content-type: application/json' \
  -d '{"model":"<model>"}' http://localhost:20128/api/combos/<combo-id>/health/restore
```

## Success signals

- After a permanent failure, `worker` models list no longer contains the member and `health` shows it with `removedAt`.
- After repeat temporary failures, `blocked: true` with a growing `benchRemainingMs` (doubling, capped at 1 h).
- A single success reduces `failStreak` by 1, not to 0.
- Median latency over the next 1000 requests improves vs the 2,941 ms baseline.
