# Data Model: Dual-Store Persistence (SQLite Control-Plane + Optional Postgres Data-Plane)

## 1. SQLite Control-Plane Additions (`src/lib/db/schema.js`, `SCHEMA_VERSION = 14`)

### `chatSessions` (stays in SQLite)
| Column | Type | Constraints | Notes |
|---|---|---|---|
| `id` | `TEXT` | `PRIMARY KEY` | UUID from client/server |
| `title` | `TEXT` | `NOT NULL DEFAULT 'New Chat'` | Session display title |
| `providerId` | `TEXT` | | Last selected provider |
| `modelId` | `TEXT` | | Last selected model |
| `messages` | `TEXT` | `NOT NULL DEFAULT '[]'` | JSON array of chat messages |
| `draft` | `TEXT` | `DEFAULT ''` | Unsent input draft |
| `isActive` | `INTEGER` | `NOT NULL DEFAULT 0` | `1` for active session |
| `createdAt` | `TEXT` | `NOT NULL` | ISO-8601 timestamp |
| `updatedAt` | `TEXT` | `NOT NULL` | ISO-8601 timestamp |

Indexes: `idx_cs_updated ON chatSessions(updatedAt DESC)`

### `comboTraces` (SQLite default; Postgres when `DATABASE_URL` is set)
| Column | Type | Constraints | Notes |
|---|---|---|---|
| `id` | `INTEGER` / `BIGSERIAL` | `PRIMARY KEY` | Sequential run ID |
| `combo` | `TEXT` | `NOT NULL` | Combo name |
| `strategy` | `TEXT` | `NOT NULL` | Strategy (`fallback`, `smart`, `fusion`, etc.) |
| `status` | `TEXT` | `NOT NULL` | `trying` \| `answered` \| `failed` |
| `cost` | `REAL` / `DOUBLE PRECISION` | `DEFAULT 0` | Total run cost |
| `attempts` | `TEXT` / `JSONB` | `NOT NULL DEFAULT '[]'` | Attempt records |
| `startedAt` | `INTEGER` / `BIGINT` | `NOT NULL` | Epoch ms |
| `endedAt` | `INTEGER` / `BIGINT` | | Epoch ms |

Indexes: `idx_ct_started ON comboTraces(startedAt DESC)`

### New `kv` Scopes (SQLite `kv(scope, key, value)`)
| `scope` | `key` | `value` (JSON) | Consumer |
|---|---|---|---|
| `cliEndpointPresets` | `"default"` or `<tool>` | `Array<{ id, name, url, ... }>` | `/api/cli-tools/presets` |
| `antigravityStrikeBlocks` | `"blocks"` | `Record<string, number>` (`"connId\|model": blockedUntilMs`) | `src/sse/services/antigravityQuota.js` |
| `translatorLogs` | `<allowedFilename>` | `{ content: string, updatedAt: string }` | `/api/translator/{save,load}` |
| `modelCatalog` | `"override"` | `{ version, models, providers, etag, updatedAt }` | `modelCatalog/sync.js`, `catalogOverride.js` |

---

## 2. Store Split Boundary (When `DATABASE_URL` is Configured)

### Remains in SQLite (`data.sqlite` — Control-Plane)
- `settings`, `providerConnections`, `providerNodes`, `proxyPools`, `apiKeys`, `combos`
- `skillsHub`, `skillProfiles`, `mcpServers`, `mcpProfiles`, `mcpOAuthTokens`, `mcpOAuthStates`
- `agentAutomations`, `agentWorkflows` (definitions), `chatSessions`, `_meta`, `kv`

### Offloaded to Postgres (`DATABASE_URL` — Data-Plane, Vector & Telemetry)
| Group | Tables | Postgres Enhancements |
|---|---|---|
| **Usage & Analytics** | `usageHistory`, `usageDaily` | Concurrent writes, `TIMESTAMPTZ`, range/aggregation indexes |
| **Debug Payloads** | `requestDetails` (+ `requestLogger` sessions) | `JSONB` payload storage, no SQLite page fragmentation |
| **Cache & Semantic** | `responseCache`, `responseCacheTelemetry` | `pgvector` `vector` column + HNSW/IVFFlat index for semantic lookup |
| **Agent Memory** | `agentMemories`, `memoryRelations`, `memoryEvents` | `pgvector` similarity search (unifies existing `JEV_SUPABASE_URL` schema) |
| **LangGraph Checkpoints** | `checkpoints`, `checkpoint_writes`, `checkpoint_blobs` | `PostgresSaver` replaces separate `memory.sqlite` |
| **Hourly Rollups** | `jevHourly`, `skillPickHourly`, `tokenSaverHourly`, `promptInstructionHourly`, `mcpCallHourly` | Atomic `ON CONFLICT DO UPDATE` without `SQLITE_BUSY` |
| **Audit & Events** | `jevLogs`, `jevBreakerEvents`, `pxpipeEvents`, `delegationAlerts`, `codeModeRuns`, `agentRunInterventions`, `comboTraces` | Append-only time-series pruning |
| **Agent Run Logs** | `agentRuns`, `modelAgentRuns`, `agentWorkflowRuns` | Concurrent worker updates to `logTail` / `stepResultsJson` |
