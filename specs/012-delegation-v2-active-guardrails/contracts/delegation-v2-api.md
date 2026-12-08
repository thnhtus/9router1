# API Contracts: Delegation v2

**Feature**: `012-delegation-v2-active-guardrails` | **Date**: 2026-12-08

## 1. `PATCH /api/settings` (`delegationMonitor`)
Accepts and validates optional fields inside `delegationMonitor`:
- `loopBreakerNudge`: `boolean`
- `autoEscalateOnLoop`: `boolean`
- `escalationModel`: `string` (trimmed, max 200 chars; non-string returns `400`)

## 2. `GET /api/delegation/overview`
- `alerts.byType` includes `"shell-danger": number`.
- `scans.items[]` includes `interventions: { nudged: boolean, escalated: boolean, escalationTarget: string | null, reason: string | null } | null`.
- `guardrails.monitor` includes `loopBreakerNudge`, `autoEscalateOnLoop`, `escalationModel`.

## 3. `GET /api/delegation/alerts`
- `type` query parameter supports `"shell-danger"` alongside `"error-loop"`, `"scope-drift"`, and `"mcp-policy-denied"`.
