# Quickstart: Combo Auto-Block Failed Models (with Jev Fallback)

**Feature**: `002-combo-auto-block`

## 1. Automated Verification (Unit Tests + Lint)

```bash
cd tests && npx vitest run unit/combo-backup-bench.test.js unit/combo-credit-fallback.test.js
npx eslint open-sse/services/combo.js src/app/api/combos/route.js "src/app/api/combos/[id]/route.js" "src/app/(dashboard)/dashboard/combo-errors/ComboErrorsCard.js" tests/unit/combo-backup-bench.test.js
```

## 2. Live Verification on Running Instance (`:20128`)

> Do NOT start a second server; verify against the already-running instance on port `20128`.

1. Open `http://localhost:20128/dashboard` and navigate to **Combos / Combo Errors**.
2. Pause Jev (or leave `resolveSmartChoice` inactive) on a combo with at least 2 members where the first member fails repeatedly (e.g., 429/5xx/invalid key).
3. Send 2+ requests to `http://localhost:20128/v1/chat/completions` targeting that combo:
   - Turn 1–2: failing member is attempted first and falls back to healthy member.
   - Turn 3+: failing member is benched (`blocked: true`), so the healthy member answers on the first attempt without Jev.
4. Inspect `GET http://localhost:20128/api/combos` (or Combo Errors card) and confirm `health[combo][model]` shows `blocked: true`, `kind`, and `benchUntil`.
5. Edit/save the combo (or wait for the bench window to expire) and confirm `blocked` clears.
