# Data Model: Unified Model Agents & Delegation

**Feature**: `011-unified-model-agents-delegation` | **Schema Version**: `13` (Migration `006-unified-model-agents-delegation.js`)

## 1. `modelAgentRuns` (Additive Columns)

| Column | SQLite Type | Default | Description |
|---|---|---|---|
| `delegationStatus` | `TEXT` | `NULL` | `"clean"` \| `"flagged"` \| `"disabled"` \| `NULL` (legacy/untracked) |
| `delegationSummary` | `TEXT` | `NULL` | JSON string (redacted before write) summarizing passive scan outcome |
| `riskMeta` | `TEXT` | `NULL` | JSON string recording Jev risk-triage assessment |

### `delegationSummary` JSON Shape
```json
{
  "scanId": "dscan-1765...",
  "status": "flagged",
  "toolCallCount": 6,
  "toolResultCount": 6,
  "errorResultCount": 3,
  "maxErrorStreak": 3,
  "toolsUsed": [{ "name": "bash", "count": 3 }],
  "mutatingFiles": ["src/auth/jwt.js"],
  "sensitiveHits": ["src/auth/jwt.js"],
  "alerts": [
    { "alertType": "error-loop", "severity": "warning", "summary": "3 consecutive matching errors on bash" }
  ],
  "updatedAt": "2026-12-08T04:00:00.000Z"
}
```
*Redaction*: `mutatingFiles`, `sensitiveHits`, and `alerts[].summary` pass through `redactStringArray` / `redactDelegationText` before `JSON.stringify`.

### `riskMeta` JSON Shape
```json
{
  "risk": "high",
  "level": 4,
  "reasons": ["auth-security", "irreversible-migration"],
  "comboName": "worker",
  "choice": "cmc/deepseek/deepseek-v4.1-flash",
  "jevChoice": "kado/kado",
  "updatedAt": "2026-12-08T04:00:00.000Z"
}
```

## 2. `delegationAlerts` (Additive Column & Index)

| Column | SQLite Type | Default | Description |
|---|---|---|---|
| `modelAgentRunId` | `TEXT` | `NULL` | Optional `modelAgentRuns.id` (`mrun-...`) that triggered this alert |

### Index
```sql
CREATE INDEX IF NOT EXISTS idx_da_run ON delegationAlerts(modelAgentRunId, createdAt DESC);
```

## 3. Migration `006-unified-model-agents-delegation.js` (Idempotent)

- Uses `addColumnIfMissing(db, table, col, ddl)` (matching `005-bounded-delegation.js`).
- Adds `delegationStatus`, `delegationSummary`, `riskMeta` to `modelAgentRuns`.
- Adds `modelAgentRunId` to `delegationAlerts` and creates `idx_da_run`.
- Compatible with `bun:sqlite`, `better-sqlite3`, `node:sqlite`, and `sql.js`.
