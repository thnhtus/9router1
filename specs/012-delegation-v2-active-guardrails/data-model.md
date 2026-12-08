# Data Model: Delegation v2

**Feature**: `012-delegation-v2-active-guardrails` | **Schema Version**: `13` (unchanged — no SQLite migration needed)

## 1. Extended `settings.delegationMonitor`
```json
{
  "enabled": true,
  "loopThreshold": 3,
  "maxDistinctFiles": 12,
  "sensitivePathPatterns": ["**/auth/**", "**/payment*/**", "**/migrations/**", "**/.env*"],
  "fireAutomation": false,
  "retentionDays": 14,
  "loopBreakerNudge": false,
  "autoEscalateOnLoop": false,
  "escalationModel": ""
}
```

## 2. `shell-danger` Alert (`delegationAlerts`)
Uses existing `delegationAlerts` table with `alertType: "shell-danger"`, `severity: "high"`, `toolName` (e.g. `"bash"`), `affectedTargets` (redacted command preview, max 120 chars), and `summary` (e.g. `"Destructive shell command (rm-rf) via bash"`).

## 3. `scanEntry.interventions` & `modelAgentRuns.delegationSummary.interventions`
```json
{
  "nudged": true,
  "escalated": true,
  "escalationTarget": "L4-floor",
  "reason": "error-loop"
}
```

## 4. `assessDelegationRisk(text)` Return Shape
```json
{
  "risk": "medium",
  "minLevel": 2,
  "intent": "read-only",
  "reasons": ["irreversible-migration:read-only"]
}
```
