# Data Model: Bounded Agent Delegation

**Feature**: `007-bounded-agent-delegation` | **Date**: 2026-12-07 | **Spec**: [spec.md](./spec.md)

## 1. Schema Version & Migration Strategy

- **Schema Version**: Bump `SCHEMA_VERSION` in `src/lib/db/schema.js` from `11` → `12` so `migrate.js` creates a pre-change safety backup before applying schema updates.
- **Migration File**: Add `src/lib/db/migrations/005-bounded-delegation.js` (`version: 5`, `name: "bounded-delegation"`) and register it in `src/lib/db/migrations/index.js`.
- **Driver Compatibility**: All DDL statements use standard SQLite syntax compatible with the full fallback chain (`bun:sqlite` → `better-sqlite3` → `node:sqlite` → `sql.js`), and additive columns/tables are mirrored in `TABLES` inside `src/lib/db/schema.js` for `syncSchemaFromTables()`.

---

## 2. Table Definitions & Additive Columns

### 2.1 `agentRuns` (Additive Columns)

Extends the existing `agentRuns` table in `src/lib/db/schema.js` and `src/lib/db/repos/agentRunsRepo.js`:

| Column | Type | Default | Description |
|--------|------|---------|-------------|
| `delegationContract` | `TEXT` | `NULL` | JSON-serialized `DelegationContract` (`{ goal, inScope, outOfScope, constraints, ambiguityProtocol, autoInterruptOnViolation }`) |
| `delegationLevel` | `TEXT` | `'full'` | `'full' \| 'partial' \| 'advise-only'` |
| `workspaceBaseline` | `TEXT` | `NULL` | JSON-serialized `WorkspaceBaseline` (`{ vcs, headSha, capturedAt, baselineDir, preExistingDirty }`) |
| `diffSummary` | `TEXT` | `NULL` | JSON-serialized `DiffSummary` (`{ capturedAt, counts, files }`) |
| `sessionRef` | `TEXT` | `NULL` | Agent-native session identifier (e.g., Claude Code `session_id`) for soft-interrupt continuation / re-delegation |
| `parentRunId` | `TEXT` | `NULL` | Optional reference to an interrupted or rolled-back parent run when launching a narrowed follow-up run |

#### `DelegationContract` JSON Shape
```json
{
  "goal": "string (required when contract is provided, 1..4000 chars)",
  "inScope": ["src/routes/products.js", "src/services/**"],
  "outOfScope": ["src/auth/**", "package.json"],
  "constraints": ["Use existing cache helper", "Preserve error shapes"],
  "ambiguityProtocol": "stop-and-ask | assume-and-flag",
  "autoInterruptOnViolation": false
}
```

#### `WorkspaceBaseline` JSON Shape
```json
{
  "vcs": "git | none",
  "headSha": "abc123... | null",
  "capturedAt": "2026-12-07T03:45:00.000Z",
  "baselineDir": "/path/to/DATA_DIR/delegation-baselines/run-...",
  "preExistingDirty": {
    "src/app.js": {
      "status": " M",
      "sha256": "deadbeef...",
      "snapshotFile": "0001.bin"
    }
  }
}
```

#### `DiffSummary` JSON Shape
```json
{
  "capturedAt": "2026-12-07T03:46:12.000Z",
  "vcs": "git | none",
  "counts": {
    "inScope": 2,
    "outOfScope": 1,
    "forbidden": 0
  },
  "files": [
    {
      "path": "src/routes/products.js",
      "changeType": "modified | added | deleted | renamed",
      "scopeClass": "in-scope | out-of-scope | forbidden",
      "preExistingDirty": false,
      "rolledBack": false
    }
  ]
}
```

---

### 2.2 `agentRunInterventions` (New Table)

Records mid-run boundary warnings, soft-interrupts, hard stops, and captured structured state reports.

| Column | Type | Constraints | Description |
|--------|------|-------------|-------------|
| `id` | `TEXT` | `PRIMARY KEY` | `int-<timestamp>-<rand>` |
| `runId` | `TEXT` | `NOT NULL` | Associated `agentRuns.id` |
| `triggerType` | `TEXT` | `NOT NULL` | `'operator-soft-interrupt' \| 'auto-violation' \| 'loop-warning' \| 'hard-stop'` |
| `degraded` | `INTEGER` | `NOT NULL DEFAULT 0` | `1` when agent lacked native soft-interrupt / continuation and fell back to standard stop |
| `reason` | `TEXT` | `NULL` | Human-readable trigger reason or degradation notice |
| `stateReport` | `TEXT` | `NULL` | Redacted structured state report from the agent (or fallback status) |
| `affectedPaths` | `TEXT` | `NOT NULL DEFAULT '[]'` | JSON array of workspace-relative paths involved |
| `sessionRef` | `TEXT` | `NULL` | Captured session identifier available for narrowed re-delegation |
| `createdAt` | `TEXT` | `NOT NULL` | ISO-8601 timestamp |

**Indexes**:
- `CREATE INDEX IF NOT EXISTS idx_ari_run ON agentRunInterventions(runId, createdAt DESC)`

---

### 2.3 `delegationAlerts` (New Table)

Stores passively detected proxy red flags (`error-loop`, `scope-drift`) and MCP policy denials (`mcp-policy-denied`).

| Column | Type | Constraints | Description |
|--------|------|-------------|-------------|
| `id` | `TEXT` | `PRIMARY KEY` | `dal-<timestamp>-<rand>` |
| `sessionKey` | `TEXT` | `NOT NULL` | Derived session key (`x-rig`/`x-seat`/API-key hash/conversation fingerprint) |
| `rig` | `TEXT` | `NULL` | Optional `x-rig` header attribution |
| `seat` | `TEXT` | `NULL` | Optional `x-seat` header attribution |
| `alertType` | `TEXT` | `NOT NULL` | `'error-loop' \| 'scope-drift' \| 'mcp-policy-denied'` |
| `severity` | `TEXT` | `NOT NULL DEFAULT 'warning'` | `'warning' \| 'high'` |
| `signature` | `TEXT` | `NOT NULL` | Normalized deduplication key (`tool+target+errHash` or `profile+rule`) |
| `consecutiveCount` | `INTEGER` | `NOT NULL DEFAULT 1` | Consecutive error count or distinct file count at trigger time |
| `affectedTargets` | `TEXT` | `NOT NULL DEFAULT '[]'` | JSON array of offending file paths or tool targets (redacted) |
| `profileSlug` | `TEXT` | `NULL` | MCP profile slug (for `mcp-policy-denied`) |
| `toolName` | `TEXT` | `NULL` | Tool name involved in loop or policy denial |
| `summary` | `TEXT` | `NULL` | Redacted human-readable alert summary |
| `acknowledged` | `INTEGER` | `NOT NULL DEFAULT 0` | `0` = active, `1` = acknowledged by operator |
| `createdAt` | `TEXT` | `NOT NULL` | ISO-8601 timestamp |

**Indexes**:
- `CREATE INDEX IF NOT EXISTS idx_da_created ON delegationAlerts(createdAt DESC)`
- `CREATE INDEX IF NOT EXISTS idx_da_ack ON delegationAlerts(acknowledged, createdAt DESC)`

---

### 2.4 `mcpProfiles` (Additive Column)

Extends `mcpProfiles` in `src/lib/db/schema.js` and `src/lib/db/repos/mcpProfilesRepo.js`:

| Column | Type | Default | Description |
|--------|------|---------|-------------|
| `scopePolicy` | `TEXT` | `'{}'` | JSON-serialized `ToolScopePolicy` |

#### `ToolScopePolicy` JSON Shape
```json
{
  "enabled": false,
  "mode": "unrestricted | read-only | bounded",
  "deniedPathPatterns": ["**/.env*", "src/auth/**"],
  "allowedToolNames": []
}
```

---

### 2.5 `settings` JSON Extensions (`src/lib/db/repos/settingsRepo.js`)

1. **`delegationMonitor`**:
   ```json
   {
     "enabled": true,
     "loopThreshold": 3,
     "maxDistinctFiles": 12,
     "sensitivePathPatterns": ["**/auth/**", "**/payment*/**", "**/migrations/**", "**/.env*"],
     "fireAutomation": false,
     "retentionDays": 14
   }
   ```
2. **`promptInstructions[]` entries**:
   Existing items gain optional `presetId: string | null` (e.g., `"delegation-checkpoint-summary"`, `"delegation-ambiguity-strict"`, `"delegation-scope-guard"`) so built-in delegation presets can be toggled and deduplicated cleanly.

---

## 3. Validation Rules

- **`DelegationContract`**:
  - `goal` MUST be a non-empty string (`1..4000` chars) when structured delegation is used.
  - `delegationLevel` MUST be one of `full`, `partial`, `advise-only`.
  - `ambiguityProtocol` MUST be `stop-and-ask` or `assume-and-flag` (defaults to `stop-and-ask` when `delegationLevel !== "full"`).
  - `inScope` and `outOfScope` entries MUST be relative POSIX-style patterns (no leading `/`, no `..` path traversal segments).
  - Compiled prompt MUST NOT exceed `MAX_PROMPT_CHARS` (`24000` default); oversized contracts are rejected with `400` rather than truncated.
- **`ToolScopePolicy`**:
  - `mode` MUST be `unrestricted`, `read-only`, or `bounded`.
  - Every `deniedPathPatterns` entry MUST be a non-empty relative glob without `..` traversal and <= 256 chars; invalid patterns fail `POST`/`PATCH` with HTTP `400`.
- **`RollbackRequest`**:
  - `paths` MUST be a non-empty array of workspace-relative paths present in the run's `diffSummary.files` whose canonical `realpath` resolves inside the run's `safeCwd`.
- **Secret Redaction**:
  - All `stateReport`, `logTail`, `summary`, `affectedTargets`, and diff previews pass through `redactSecretsInText` / `redactDelegationText` before DB persistence or API response.

---

## 4. State Transitions

### 4.1 `AgentRun.status`
```text
  queued ──▶ running ──▶ succeeded
                │  ▲
                │  └── (resume / narrowed follow-up creates child run with parentRunId)
                ├──▶ soft_interrupting ──▶ interrupted
                ├──▶ stopped
                ├──▶ failed
                └──▶ timeout
```

### 4.2 `FileChangeRecord.rolledBack`
```text
  detected (rolledBack: false) ──[POST /rollback for path]──▶ restored to baseline (rolledBack: true)
```
