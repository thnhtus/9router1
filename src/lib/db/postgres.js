// Optional Postgres data-plane — gated entirely by DATABASE_URL.
//
// Nothing here is imported at boot unless DATABASE_URL is set, and `pg` is
// lazy-loaded on first use, so a plain install (SQLite only) never requires
// the `pg` package or opens a network connection. All failures are fail-open:
// data-plane writes degrade instead of failing /v1/chat/completions.

const globalState = globalThis.__pgDataPlane || (globalThis.__pgDataPlane = {
  pool: null,
  initPromise: null,
  initialized: false,
  healthy: false,
  vector: false,
  error: null,
});

export function isPostgresEnabled() {
  return Boolean(process.env.DATABASE_URL);
}

export function getPostgresHealth() {
  return {
    enabled: isPostgresEnabled(),
    initialized: globalState.initialized,
    healthy: globalState.healthy,
    vector: globalState.vector,
    error: globalState.error,
  };
}

async function loadPg() {
  try {
    const mod = await import(/* webpackIgnore: true */ "pg");
    return mod.default || mod;
  } catch (err) {
    globalState.error = `pg unavailable: ${err?.message || err}`;
    return null;
  }
}

export async function getPgPool() {
  if (!isPostgresEnabled()) return null;
  if (globalState.pool) return globalState.pool;
  if (globalState.initPromise) return globalState.initPromise;
  globalState.initPromise = (async () => {
    const pg = await loadPg();
    if (!pg) return null;
    try {
      globalState.pool = new pg.Pool({
        connectionString: process.env.DATABASE_URL,
        max: Number(process.env.PG_POOL_MAX || 10),
        idleTimeoutMillis: 30_000,
        connectionTimeoutMillis: 5_000,
        application_name: "9router-dataplane",
      });
      globalState.pool.on("error", (err) => {
        globalState.healthy = false;
        globalState.error = err?.message || String(err);
      });
      return globalState.pool;
    } catch (err) {
      globalState.error = err?.message || String(err);
      return null;
    } finally {
      globalState.initPromise = null;
    }
  })();
  return globalState.initPromise;
}

// Idempotent data-plane schema. camelCase identifiers are quoted so the SQL
// is identical to the SQLite column names used by the repos.
const DDL = [
  `CREATE TABLE IF NOT EXISTS "usageHistory" (
    id BIGSERIAL PRIMARY KEY,
    timestamp TIMESTAMPTZ NOT NULL,
    provider TEXT, model TEXT, "connectionId" TEXT, combo TEXT, "apiKey" TEXT, endpoint TEXT,
    "promptTokens" INTEGER DEFAULT 0, "completionTokens" INTEGER DEFAULT 0,
    cost DOUBLE PRECISION DEFAULT 0, status TEXT, tokens JSONB, meta JSONB, traceId TEXT
  )`,
  `CREATE INDEX IF NOT EXISTS idx_pg_uh_ts ON "usageHistory"(timestamp DESC)`,
  `CREATE INDEX IF NOT EXISTS idx_pg_uh_apikey ON "usageHistory"("apiKey", timestamp DESC)`,
  `CREATE TABLE IF NOT EXISTS "usageDaily" ( "dateKey" TEXT PRIMARY KEY, data JSONB NOT NULL )`,
  `CREATE TABLE IF NOT EXISTS "appMeta" ( key TEXT PRIMARY KEY, value TEXT NOT NULL )`,
  `CREATE TABLE IF NOT EXISTS "requestDetails" (
    id TEXT PRIMARY KEY, timestamp TIMESTAMPTZ NOT NULL, provider TEXT, model TEXT,
    "connectionId" TEXT, status TEXT, data JSONB NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_pg_rd_ts ON "requestDetails"(timestamp DESC)`,
  `CREATE TABLE IF NOT EXISTS "responseCache" (
    key TEXT PRIMARY KEY, "tenantId" TEXT, provider TEXT, model TEXT, "sourceFormat" TEXT,
    body TEXT, "bodyEncoding" TEXT, "rawBytes" INTEGER, "hitCount" INTEGER DEFAULT 0,
    status INTEGER, headers TEXT, usage TEXT, "savedCost" DOUBLE PRECISION, bytes INTEGER,
    "createdAt" BIGINT, "expiresAt" BIGINT, "lastAccessedAt" BIGINT, "promptText" TEXT,
    embedding vector, "systemHash" TEXT
  )`,
  `CREATE INDEX IF NOT EXISTS idx_pg_rc_exp ON "responseCache"("expiresAt")`,
  `CREATE TABLE IF NOT EXISTS "agentMemories" (
    id TEXT PRIMARY KEY, owner_type TEXT NOT NULL, owner_id TEXT NOT NULL, type TEXT NOT NULL,
    content TEXT NOT NULL, metadata JSONB, embedding vector, confidence DOUBLE PRECISION DEFAULT 1.0,
    importance DOUBLE PRECISION DEFAULT 0.5, version INTEGER DEFAULT 1,
    created_at TIMESTAMPTZ NOT NULL, updated_at TIMESTAMPTZ NOT NULL,
    last_accessed_at TIMESTAMPTZ, expires_at TIMESTAMPTZ
  )`,
  `CREATE INDEX IF NOT EXISTS idx_pg_am_owner ON "agentMemories"(owner_type, owner_id)`,
  // Harness ingest idempotency: retries of the same memory write carry the same
  // metadata.entryKey; the partial unique index makes the retry a no-op.
  `CREATE UNIQUE INDEX IF NOT EXISTS idx_pg_am_entry_key ON "agentMemories"((metadata->>'entryKey')) WHERE metadata->>'entryKey' IS NOT NULL`,
  `CREATE TABLE IF NOT EXISTS "memoryRelations" (
    id BIGSERIAL PRIMARY KEY, "sourceId" TEXT NOT NULL, "targetId" TEXT NOT NULL,
    "relationType" TEXT NOT NULL, "createdAt" TIMESTAMPTZ NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS "memoryEvents" (
    id BIGSERIAL PRIMARY KEY, "sessionId" TEXT, agent TEXT, kind TEXT NOT NULL,
    payload JSONB NOT NULL, ts BIGINT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS "comboTraces" (
    id BIGSERIAL PRIMARY KEY, combo TEXT NOT NULL, strategy TEXT NOT NULL, status TEXT NOT NULL,
    cost DOUBLE PRECISION DEFAULT 0, attempts JSONB NOT NULL DEFAULT '[]',
    "startedAt" BIGINT NOT NULL, "endedAt" BIGINT, level TEXT, "levelSource" TEXT
  )`,
  // Additive for deployments whose comboTraces predates the difficulty columns.
  `ALTER TABLE "comboTraces" ADD COLUMN IF NOT EXISTS level TEXT`,
  `ALTER TABLE "comboTraces" ADD COLUMN IF NOT EXISTS "levelSource" TEXT`,
  `CREATE INDEX IF NOT EXISTS idx_pg_ct_started ON "comboTraces"("startedAt" DESC)`,
  `CREATE TABLE IF NOT EXISTS "jevLogs" (
    id BIGSERIAL PRIMARY KEY, "createdAt" TEXT NOT NULL, "comboName" TEXT, "routerModel" TEXT,
    choice TEXT, confidence DOUBLE PRECISION, "latencyMs" INTEGER, status INTEGER, error TEXT,
    request JSONB, response JSONB
  )`,
  `CREATE TABLE IF NOT EXISTS "jevBreakerEvents" (
    id BIGSERIAL PRIMARY KEY, at TEXT NOT NULL, kind TEXT NOT NULL,
    "failStreak" INTEGER DEFAULT 0, reason TEXT, until TEXT
  )`,
  `CREATE TABLE IF NOT EXISTS "pxpipeEvents" ( id BIGSERIAL PRIMARY KEY, ts BIGINT NOT NULL, data JSONB NOT NULL )`,
  `CREATE INDEX IF NOT EXISTS idx_pg_pxe_ts ON "pxpipeEvents"(ts)`,
  `CREATE TABLE IF NOT EXISTS "delegationAlerts" (
    id TEXT PRIMARY KEY, "sessionKey" TEXT NOT NULL, rig TEXT, seat TEXT, "alertType" TEXT NOT NULL,
    severity TEXT NOT NULL DEFAULT 'warning', signature TEXT NOT NULL,
    "consecutiveCount" INTEGER NOT NULL DEFAULT 1, "affectedTargets" JSONB NOT NULL DEFAULT '[]',
    "profileSlug" TEXT, "toolName" TEXT, summary TEXT, acknowledged INTEGER NOT NULL DEFAULT 0,
    "modelAgentRunId" TEXT, "createdAt" TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS "codeModeRuns" (
    id TEXT PRIMARY KEY, "profileSlug" TEXT NOT NULL, "clientName" TEXT, "codeHash" TEXT,
    "codePreview" TEXT, "codeFull" TEXT, calls INTEGER NOT NULL DEFAULT 0,
    "durationMs" INTEGER NOT NULL DEFAULT 0, status TEXT NOT NULL, "errorCode" TEXT,
    error TEXT, "outputChars" INTEGER NOT NULL DEFAULT 0, truncated INTEGER NOT NULL DEFAULT 0,
    "createdAt" TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS "agentRuns" (
    id TEXT PRIMARY KEY, provider TEXT NOT NULL, status TEXT NOT NULL, prompt TEXT NOT NULL,
    cwd TEXT, pid INTEGER, "exitCode" INTEGER, error TEXT, "logTail" TEXT,
    "startedAt" TEXT, "endedAt" TEXT, "delegationContract" TEXT,
    "delegationLevel" TEXT NOT NULL DEFAULT 'full', "workspaceBaseline" TEXT,
    "diffSummary" TEXT, "sessionRef" TEXT, "parentRunId" TEXT,
    "createdAt" TEXT NOT NULL, "updatedAt" TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS "agentRunInterventions" (
    id TEXT PRIMARY KEY, "runId" TEXT NOT NULL, "triggerType" TEXT NOT NULL,
    degraded INTEGER NOT NULL DEFAULT 0, reason TEXT, "stateReport" TEXT,
    "affectedPaths" JSONB NOT NULL DEFAULT '[]', "sessionRef" TEXT, "createdAt" TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS "modelAgentRuns" (
    id TEXT PRIMARY KEY, model TEXT NOT NULL, prompt TEXT NOT NULL, status TEXT NOT NULL,
    output TEXT, "tokensTotal" INTEGER DEFAULT 0, requests JSONB NOT NULL DEFAULT '[]',
    error TEXT, source TEXT NOT NULL DEFAULT 'agent', "routeModel" TEXT, endpoint TEXT,
    "delegationStatus" TEXT, "delegationSummary" JSONB, "riskMeta" JSONB,
    "startedAt" TEXT, "endedAt" TEXT, "createdAt" TEXT NOT NULL, "updatedAt" TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS "agentWorkflowRuns" (
    id TEXT PRIMARY KEY, "workflowId" TEXT NOT NULL, "workflowName" TEXT NOT NULL,
    "triggerType" TEXT NOT NULL DEFAULT 'manual', status TEXT NOT NULL,
    "currentStepIndex" INTEGER NOT NULL DEFAULT 0, "inputJson" JSONB,
    "stepResultsJson" JSONB NOT NULL DEFAULT '[]', error TEXT,
    "startedAt" TEXT, "endedAt" TEXT, "createdAt" TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS "jevHourly" (
    hour TEXT NOT NULL, "comboName" TEXT NOT NULL DEFAULT '', total INTEGER NOT NULL DEFAULT 0,
    failed INTEGER NOT NULL DEFAULT 0, skipped INTEGER NOT NULL DEFAULT 0,
    "latencySum" INTEGER NOT NULL DEFAULT 0, "latencyN" INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (hour, "comboName")
  )`,
  `CREATE TABLE IF NOT EXISTS "skillPickHourly" (
    hour TEXT NOT NULL, source TEXT NOT NULL DEFAULT '', skill TEXT NOT NULL DEFAULT '',
    picks INTEGER NOT NULL DEFAULT 0, requests INTEGER NOT NULL DEFAULT 0,
    "withSkill" INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (hour, source, skill)
  )`,
  `CREATE TABLE IF NOT EXISTS "tokenSaverHourly" (
    hour TEXT NOT NULL, level TEXT NOT NULL DEFAULT '', total INTEGER NOT NULL DEFAULT 0,
    "lossyApplied" INTEGER NOT NULL DEFAULT 0, "lossyBlocked" INTEGER NOT NULL DEFAULT 0,
    "lossyOff" INTEGER NOT NULL DEFAULT 0, "rtkHits" INTEGER NOT NULL DEFAULT 0,
    "headroomSaved" INTEGER NOT NULL DEFAULT 0, caveman INTEGER NOT NULL DEFAULT 0,
    pxpipe INTEGER NOT NULL DEFAULT 0, custom INTEGER NOT NULL DEFAULT 0,
    ponytail INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (hour, level)
  )`,
  `CREATE TABLE IF NOT EXISTS "promptInstructionHourly" (
    hour TEXT NOT NULL, "instructionId" TEXT NOT NULL, total INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (hour, "instructionId")
  )`,
  `CREATE TABLE IF NOT EXISTS "mcpCallHourly" (
    hour TEXT NOT NULL, server TEXT NOT NULL, tool TEXT NOT NULL DEFAULT '',
    source TEXT NOT NULL DEFAULT 'hub', calls INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (hour, server, tool, source)
  )`,
  // Additive for deployments whose usageHistory predates the traceId column (spec 041 US4).
  `ALTER TABLE "usageHistory" ADD COLUMN IF NOT EXISTS traceId TEXT`,
  `ALTER TABLE "usageHistory" ADD COLUMN IF NOT EXISTS dedupe_key TEXT`,
  `CREATE UNIQUE INDEX IF NOT EXISTS idx_pg_uh_dedupe ON "usageHistory"(dedupe_key) WHERE dedupe_key IS NOT NULL`,
  `CREATE TABLE IF NOT EXISTS "agentWorkflowTriggerEvents" (
    id TEXT PRIMARY KEY, "workflowId" TEXT, "workflowName" TEXT,
    "triggerType" TEXT NOT NULL, outcome TEXT NOT NULL, reason TEXT NOT NULL DEFAULT '',
    "runId" TEXT, "inputSummary" TEXT, "metaJson" JSONB NOT NULL DEFAULT '{}'::jsonb,
    "createdAt" TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_pg_awte_created ON "agentWorkflowTriggerEvents"("createdAt" DESC)`,
  `ALTER TABLE "agentWorkflowRuns" ADD COLUMN IF NOT EXISTS "triggerEventId" TEXT`,
  `ALTER TABLE "agentWorkflowRuns" ADD COLUMN IF NOT EXISTS "skipReason" TEXT`,
  `ALTER TABLE "agentWorkflowRuns" ADD COLUMN IF NOT EXISTS "attemptCount" INTEGER NOT NULL DEFAULT 0`,
  `CREATE INDEX IF NOT EXISTS idx_pg_ar_created ON "agentRuns"("createdAt" DESC)`,
  `CREATE INDEX IF NOT EXISTS idx_pg_mar_created ON "modelAgentRuns"("createdAt" DESC)`,
];

export async function initPostgres() {
  if (!isPostgresEnabled()) return false;
  if (globalState.initialized) return globalState.healthy;
  const pool = await getPgPool();
  if (!pool) {
    globalState.initialized = true;
    globalState.healthy = false;
    return false;
  }
  try {
    // Probe pgvector; a missing extension is fine (semantic features degrade).
    try {
      await pool.query("CREATE EXTENSION IF NOT EXISTS vector");
      globalState.vector = true;
    } catch {
      globalState.vector = false;
    }
    for (const sql of DDL) {
      try {
        await pool.query(sql);
      } catch (err) {
        // A vector column without the extension fails: retry as TEXT so the rest boots.
        if (/vector/i.test(sql)) {
          try { await pool.query(sql.replace(/ vector\b/g, " TEXT")); } catch {}
        } else {
          globalState.error = err?.message || String(err);
        }
      }
    }
    globalState.healthy = true;
    globalState.initialized = true;
    globalState.error = null;
    return true;
  } catch (err) {
    globalState.error = err?.message || String(err);
    globalState.healthy = false;
    globalState.initialized = true;
    return false;
  }
}

// Run a query on the data plane. Returns null (fail-open) when disabled or on error.
export async function pgQuery(text, params = []) {
  if (!isPostgresEnabled()) return null;
  try {
    const pool = await getPgPool();
    if (!pool) return null;
    if (!globalState.initialized) await initPostgres();
    if (!globalState.healthy) return null;
    return await pool.query(text, params);
  } catch (err) {
    globalState.healthy = false;
    globalState.error = err?.message || String(err);
    return null;
  }
}

// Run a function with a checked-out Postgres client inside BEGIN/COMMIT.
// Fail-open: returns null when the data plane is disabled/unavailable or the
// transaction fails (after rollback), so callers can fall back to SQLite.
export async function pgTransaction(fn) {
  if (!isPostgresEnabled()) return null;
  let client = null;
  try {
    const pool = await getPgPool();
    if (!pool) return null;
    if (!globalState.initialized) await initPostgres();
    if (!globalState.healthy) return null;
    client = await pool.connect();
    await client.query("BEGIN");
    const result = await fn(client);
    await client.query("COMMIT");
    return result;
  } catch (err) {
    try { if (client) await client.query("ROLLBACK"); } catch {}
    globalState.error = err?.message || String(err);
    return null;
  } finally {
    try { client?.release(); } catch {}
  }
}

// ─── SQLite-shaped helpers ("?" placeholders) for repos shared with the SQLite adapter ───
// Each returns null when the data plane is off/errors, so callers fall back to SQLite.
const toPg = (sql) => {
  let i = 0;
  return sql.replace(/\?/g, () => `$${++i}`);
};

export async function pgAll(sql, params = []) {
  const res = await pgQuery(toPg(sql), params);
  return res ? res.rows : null;
}

export async function pgGet(sql, params = []) {
  const rows = await pgAll(sql, params);
  return rows ? rows[0] || null : null;
}

export async function pgRun(sql, params = []) {
  const res = await pgQuery(toPg(sql), params);
  return res ? { changes: res.rowCount } : null;
}

// ─── Mirror helpers: keep a SQLite-owned write visible in Postgres (fail-open, fire-and-forget) ───
const encVal = (v) => {
  if (v === undefined) return null;
  if (v === null) return null;
  if (typeof v === "boolean") return v ? 1 : 0;
  if (typeof v === "object") return JSON.stringify(v);
  return v;
};

/** Insert one row. `row` keys must match Postgres column names. No-op when the data plane is off. */
export async function pgMirrorInsert(table, row) {
  if (!isPostgresEnabled() || !row) return null;
  const cols = Object.keys(row);
  const sql = `INSERT INTO "${table}" (${cols.map((c) => `"${c}"`).join(",")}) VALUES (${cols.map((_, i) => `$${i + 1}`).join(",")})`;
  return pgQuery(sql, cols.map((c) => encVal(row[c])));
}

/** Upsert one row keyed on `pk` (default "id"). No-op when the data plane is off. */
export async function pgMirrorUpsert(table, row, pk = "id") {
  if (!isPostgresEnabled() || !row || row[pk] == null) return null;
  const cols = Object.keys(row);
  const sets = cols.filter((c) => c !== pk).map((c) => `"${c}" = EXCLUDED."${c}"`).join(", ");
  const tail = sets ? ` ON CONFLICT ("${pk}") DO UPDATE SET ${sets}` : ` ON CONFLICT ("${pk}") DO NOTHING`;
  const sql = `INSERT INTO "${table}" (${cols.map((c) => `"${c}"`).join(",")}) VALUES (${cols.map((_, i) => `$${i + 1}`).join(",")})${tail}`;
  return pgQuery(sql, cols.map((c) => encVal(row[c])));
}

/** Update columns of one row keyed on `pk`. No-op when the data plane is off. */
export async function pgMirrorUpdate(table, pkValue, patch, pk = "id") {
  if (!isPostgresEnabled() || !patch) return null;
  const cols = Object.keys(patch);
  if (!cols.length) return null;
  const sets = cols.map((c, i) => `"${c}" = $${i + 2}`).join(", ");
  return pgQuery(`UPDATE "${table}" SET ${sets} WHERE "${pk}" = $1`, [pkValue, ...cols.map((c) => encVal(patch[c]))]);
}

/** Delete by raw WHERE clause, e.g. pgMirrorDelete("agentRuns", "\"parentRunId\" = $1", [id]). */
export async function pgMirrorDelete(table, where, params = []) {
  if (!isPostgresEnabled()) return null;
  return pgQuery(`DELETE FROM "${table}" WHERE ${where}`, params);
}

export async function closePostgres() {
  if (globalState.pool) {
    try { await globalState.pool.end(); } catch {}
  }
  globalState.pool = null;
  globalState.initialized = false;
  globalState.healthy = false;
}
