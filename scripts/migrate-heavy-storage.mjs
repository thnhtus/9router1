// 049 heavy storage migration: SQLite -> Supabase REST (or direct Postgres via DATABASE_URL).
// Idempotent copy/verify/cleanup/vacuum. No data is deleted without --cleanup --backup --verify.
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import Database from "better-sqlite3";

function loadEnv(file) {
  if (!fs.existsSync(file)) return;
  for (const line of fs.readFileSync(file, "utf8").split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (m && !process.env[m[1]]) process.env[m[1]] = m[2].replace(/^"|"$/g, "");
  }
}
loadEnv(path.join(process.cwd(), ".env"));
loadEnv(path.join(process.cwd(), ".env.local"));

export function normalizeEpoch(v) {
  if (typeof v === "number" && Number.isFinite(v)) return Math.trunc(v);
  const s = String(v ?? "").trim();
  if (!s) return Date.now();
  if (/^-?\d+(\.\d+)?$/.test(s)) return Math.trunc(Number(s));
  const d = Date.parse(s);
  return Number.isNaN(d) ? Date.now() : d;
}
export function computeUsageDedupeKey(r) {
  const tuple = [r.timestamp ?? "", r.provider ?? "", r.model ?? "", r.connectionId ?? "", r.apiKey ?? "", Number(r.promptTokens) || 0, Number(r.completionTokens) || 0].join("|");
  return crypto.createHash("sha256").update(tuple).digest("hex").slice(0, 40);
}
function parseJson(s, fb) { if (s == null) return fb; if (typeof s === "object") return s; try { return JSON.parse(s); } catch { return fb; } }
function sha(s) { return crypto.createHash("sha1").update(String(s)).digest("hex").slice(0, 24); }
function nowIso() { return new Date().toISOString(); }

export function normalizeComboRows(rows) {
  const norm = (rows || []).map((r, i) => ({
    id: r.id != null && String(r.id).trim() ? String(r.id) : `legacy-combo-${sha(`${r.rowid ?? i}:${r.combo}:${r.startedAt}`)}`,
    combo: r.combo, strategy: r.strategy, status: r.status, cost: Number(r.cost) || 0,
    attempts: parseJson(r.attempts, []), started_at: normalizeEpoch(r.startedAt),
    ended_at: r.endedAt == null ? null : normalizeEpoch(r.endedAt), level: r.level ?? null, level_source: r.levelSource ?? null,
  }));
  norm.sort((a, b) => b.started_at - a.started_at || String(b.id).localeCompare(String(a.id)));
  return norm.slice(0, 100);
}

const SUPABASE_ENTITIES = {
  requestDetails: {
    sqlite: "requestDetails", table: "request_details", conflict: "id",
    map: (r) => ({ id: r.id, timestamp: r.timestamp, provider: r.provider, model: r.model, connection_id: r.connectionId, status: r.status, data: parseJson(r.data, {}) }),
    key: (r) => r.id,
  },
  modelAgentRuns: {
    sqlite: "modelAgentRuns", table: "model_agent_runs", conflict: "id",
    map: (r) => ({
      id: r.id, model: r.model, prompt: r.prompt, status: r.status, output: r.output, tokens_total: Number(r.tokensTotal || 0),
      requests: parseJson(r.requests, []), error: r.error, source: r.source || "agent", route_model: r.routeModel, endpoint: r.endpoint,
      delegation_status: r.delegationStatus, delegation_summary: parseJson(r.delegationSummary, null), risk_meta: parseJson(r.riskMeta, null),
      started_at: r.startedAt, ended_at: r.endedAt, created_at: r.createdAt, updated_at: r.updatedAt,
    }),
    key: (r) => r.id,
  },
  comboTraces: {
    sqlite: "comboTraces", table: "combo_traces", conflict: "id",
    select: (rows) => normalizeComboRows(rows), map: (r) => r, key: (r) => r.id, skipOriginal: true,
  },
  usageHistory: {
    sqlite: "usageHistory", table: "usage_history", conflict: "dedupe_key",
    map: (r) => ({
      dedupe_key: computeUsageDedupeKey(r), timestamp: r.timestamp, provider: r.provider, model: r.model,
      connection_id: r.connectionId, api_key: r.apiKey, endpoint: r.endpoint,
      prompt_tokens: Number(r.promptTokens || 0), completion_tokens: Number(r.completionTokens || 0),
      cost: Number(r.cost || 0), status: r.status, tokens: parseJson(r.tokens, {}), meta: parseJson(r.meta, {}),
      combo: r.combo, trace_id: r.traceId ?? null,
    }),
    key: (r) => computeUsageDedupeKey(r),
  },
  usageDaily: {
    sqlite: "usageDaily", table: "usage_daily", conflict: "date_key",
    map: (r) => ({ date_key: r.dateKey, data: parseJson(r.data, {}) }), key: (r) => r.dateKey,
  },
  tokenSaverHourly: {
    sqlite: "tokenSaverHourly", table: "token_saver_hourly", conflict: "hour,level",
    map: (r) => ({ hour: r.hour, level: r.level || "", total: r.total || 0, lossy_applied: r.lossyApplied || 0, lossy_blocked: r.lossyBlocked || 0, lossy_off: r.lossyOff || 0, rtk_hits: r.rtkHits || 0, headroom_saved: r.headroomSaved || 0, caveman: r.caveman || 0, pxpipe: r.pxpipe || 0, custom: r.custom || 0, ponytail: r.ponytail || 0 }),
    key: (r) => `${r.hour}|${r.level || ""}`,
  },
  promptInstructionHourly: {
    sqlite: "promptInstructionHourly", table: "prompt_instruction_hourly", conflict: "hour,instruction_id",
    map: (r) => ({ hour: r.hour, instruction_id: r.instructionId, total: r.total || 0 }), key: (r) => `${r.hour}|${r.instructionId}`,
  },
  skillPickHourly: {
    sqlite: "skillPickHourly", table: "skill_pick_hourly", conflict: "hour,source,skill",
    map: (r) => ({ hour: r.hour, source: r.source || "", skill: r.skill || "", picks: r.picks || 0, requests: r.requests || 0, with_skill: r.withSkill || 0 }),
    key: (r) => `${r.hour}|${r.source || ""}|${r.skill || ""}`,
  },
  mcpCallHourly: {
    sqlite: "mcpCallHourly", table: "mcp_call_hourly", conflict: "hour,server,tool,source",
    map: (r) => ({ hour: r.hour, server: r.server, tool: r.tool || "", source: r.source || "hub", calls: r.calls || 0 }),
    key: (r) => `${r.hour}|${r.server}|${r.tool || ""}|${r.source || "hub"}`,
  },
  agentWorkflowTriggerEvents: {
    sqlite: "agentWorkflowTriggerEvents", table: "agent_workflow_trigger_events", conflict: "id",
    map: (r) => ({ id: r.id, workflow_id: r.workflowId, workflow_name: r.workflowName, trigger_type: r.triggerType, outcome: r.outcome, reason: r.reason, run_id: r.runId, input_summary: r.inputSummary, meta: parseJson(r.metaJson, {}), created_at: r.createdAt }),
    key: (r) => r.id,
  },
  agentWorkflowRuns: {
    sqlite: "agentWorkflowRuns", table: "agent_workflow_runs", conflict: "id",
    map: (r) => ({ id: r.id, workflow_id: r.workflowId, workflow_name: r.workflowName, trigger_type: r.triggerType, trigger_event_id: r.triggerEventId, status: r.status, skip_reason: r.skipReason, current_step_index: r.currentStepIndex || 0, attempt_count: r.attemptCount || 0, input_json: parseJson(r.inputJson, {}), step_results_json: parseJson(r.stepResultsJson, []), error: r.error, started_at: r.startedAt, ended_at: r.endedAt, created_at: r.createdAt }),
    key: (r) => r.id,
  },
  agentRuns: {
    sqlite: "agentRuns", table: "agent_runs", conflict: "id",
    map: (r) => ({ id: r.id, provider: r.provider, status: r.status, prompt: r.prompt, cwd: r.cwd, pid: r.pid, exit_code: r.exitCode, error: r.error, log_tail: r.logTail, started_at: r.startedAt, ended_at: r.endedAt, delegation_contract: parseJson(r.delegationContract, null), delegation_level: r.delegationLevel || "full", workspace_baseline: parseJson(r.workspaceBaseline, null), diff_summary: parseJson(r.diffSummary, null), session_ref: r.sessionRef, parent_run_id: r.parentRunId, created_at: r.createdAt, updated_at: r.updatedAt }),
    key: (r) => r.id,
  },
  agentRunInterventions: {
    sqlite: "agentRunInterventions", table: "agent_run_interventions", conflict: "id",
    map: (r) => ({ id: r.id, run_id: r.runId, trigger_type: r.triggerType, degraded: r.degraded || 0, reason: r.reason, state_report: r.stateReport, affected_paths: parseJson(r.affectedPaths, []), session_ref: r.sessionRef, created_at: r.createdAt }),
    key: (r) => r.id,
  },
  delegationAlerts: {
    sqlite: "delegationAlerts", table: "delegation_alerts", conflict: "id",
    map: (r) => ({ id: r.id, session_key: r.sessionKey, rig: r.rig, seat: r.seat, alert_type: r.alertType, severity: r.severity || "warning", signature: r.signature, consecutive_count: r.consecutiveCount || 1, affected_targets: parseJson(r.affectedTargets, []), profile_slug: r.profileSlug, tool_name: r.toolName, summary: r.summary, acknowledged: r.acknowledged || 0, model_agent_run_id: r.modelAgentRunId, created_at: r.createdAt }),
    key: (r) => r.id,
  },
  jevLogs: {
    sqlite: "jevLogs", table: "jev_logs", conflict: "dedupe_key",
    map: (r) => ({ dedupe_key: sha(`${r.id}:${r.createdAt}:${r.comboName}:${r.choice}`), created_at: r.createdAt, combo_name: r.comboName, router_model: r.routerModel, choice: r.choice, confidence: r.confidence, latency_ms: r.latencyMs, status: r.status, error: r.error, request: parseJson(r.request, null), response: parseJson(r.response, null) }),
    key: (r) => sha(`${r.id}:${r.createdAt}:${r.comboName}:${r.choice}`),
  },
  jevHourly: {
    sqlite: "jevHourly", table: "jev_hourly", conflict: "instance_id,hour,combo_name",
    map: async (r, ctx) => ({ instance_id: await ctx.instanceId(), hour: r.hour, combo_name: r.comboName || "", total: r.total || 0, failed: r.failed || 0, skipped: r.skipped || 0, latency_sum: r.latencySum || 0, latency_n: r.latencyN || 0 }),
    key: (r) => `${r.hour}|${r.comboName || ""}`,
  },
  jevBreakerEvents: {
    sqlite: "jevBreakerEvents", table: "jev_breaker_events", conflict: "instance_id,local_id",
    map: async (r, ctx) => ({ instance_id: await ctx.instanceId(), local_id: String(r.id), at: r.at, kind: r.kind, fail_streak: r.failStreak || 0, reason: r.reason, until: r.until ?? null }),
    key: (r) => String(r.id),
  },
};

export const MIGRATION_ENTITIES = Object.keys(SUPABASE_ENTITIES);

async function runPool(items, workers, fn) {
  let idx = 0;
  const errs = [];
  const n = Math.max(1, Math.min(workers, items.length || 1));
  await Promise.all(Array.from({ length: n }, async () => {
    while (idx < items.length) {
      const i = idx++;
      try { await fn(items[i], i); } catch (e) { errs.push(e); }
    }
  }));
  if (errs.length) throw errs[0];
}

class SupaTarget {
  constructor() { this.url = (process.env.JEV_SUPABASE_URL || "").replace(/\/$/, ""); this.key = process.env.JEV_SUPABASE_SECRET_KEY || ""; }
  ok() { return Boolean(this.url && this.key); }
  async upsert(table, row, conflict) {
    const qs = conflict ? `?on_conflict=${encodeURIComponent(conflict)}` : "";
    const body = JSON.stringify(Array.isArray(row) ? row : [row]);
    const timeoutMs = Math.max(10000, Number(process.env.MIGRATE_HTTP_TIMEOUT_MS || 60000));
    let lastErr;
    for (let attempt = 0; attempt < 4; attempt++) {
      try {
        const res = await fetch(`${this.url}/rest/v1/${table}${qs}`, {
          method: "POST",
          headers: { apikey: this.key, Authorization: `Bearer ${this.key}`, "Content-Type": "application/json", Prefer: `resolution=merge-duplicates,return=minimal` },
          body,
          signal: AbortSignal.timeout(timeoutMs),
        });
        if (res.ok) return;
        const text = (await res.text()).slice(0, 200);
        const err = Object.assign(new Error(`Supabase ${table} HTTP ${res.status} ${text}`), { status: res.status });
        if (res.status === 429 || res.status >= 500) { lastErr = err; } else throw err;
        const retryAfter = Number(res.headers.get("retry-after"));
        await new Promise((r) => setTimeout(r, Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter * 1000 : 1500 * (attempt + 1)));
      } catch (e) {
        lastErr = e;
        if (attempt === 3) break;
        await new Promise((r) => setTimeout(r, 1500 * (attempt + 1)));
      }
    }
    throw lastErr;
  }
  async count(table) {
    const res = await fetch(`${this.url}/rest/v1/${table}?select=*&limit=1`, { headers: { apikey: this.key, Authorization: `Bearer ${this.key}`, Prefer: "count=exact" } });
    if (!res.ok) throw new Error(`Supabase count ${table} HTTP ${res.status}`);
    return Number(String(res.headers.get("content-range") || "").split("/").pop()) || 0;
  }
  async fetchRows(table, query) {
    const res = await fetch(`${this.url}/rest/v1/${table}?${query}`, { headers: { apikey: this.key, Authorization: `Bearer ${this.key}` } });
    if (!res.ok) throw new Error(`Supabase get ${table} HTTP ${res.status}`);
    return res.json();
  }
  async deleteWhere(table, filter) {
    const res = await fetch(`${this.url}/rest/v1/${table}?${filter}`, { method: "DELETE", headers: { apikey: this.key, Authorization: `Bearer ${this.key}`, Prefer: "return=minimal" } });
    if (!res.ok) throw new Error(`Supabase delete ${table} HTTP ${res.status}`);
  }
}

class PgTarget {
  constructor() { this.pool = null; }
  ok() { return Boolean(process.env.DATABASE_URL); }
  async connect() {
    if (this.pool) return;
    const { Pool } = await import("pg");
    const raw = process.env.DATABASE_URL;
    const u = new URL(raw);
    let host = u.hostname;
    let port = u.port || "5432";
    let user = u.username;
    // Supabase legacy direct host db.<ref>.supabase.co is retired; route through pooler.
    if (/^db\..*\.supabase\.co$/i.test(host)) {
      const ref = host.slice(3, -".supabase.co".length);
      const region = process.env.SUPABASE_POOLER_REGION || "eu-west-1";
      host = `aws-0-${region}.pooler.supabase.com`;
      port = "5432";
      user = `postgres.${ref}`;
    }
    u.hostname = host;
    u.port = String(port);
    u.username = user;
    u.searchParams.delete("sslmode");
    u.searchParams.delete("uselibpqcompat");
    this.pool = new Pool({
      connectionString: u.toString(),
      ssl: /supabase|pooler/.test(host) ? { rejectUnauthorized: false } : undefined,
      max: Math.max(1, Number(process.env.MIGRATE_CONCURRENCY || 4)),
      connectionTimeoutMillis: 15000,
      idleTimeoutMillis: 30000,
    });
    const r = await this.pool.query("select 1 as ok");
    if (!r?.rows?.[0]) throw new Error("direct Postgres connection failed");
    console.error(`[migrate] direct Postgres pooler connected (${host}:${port}, user=${user})`);
  }
  async upsert(table, rows, conflict) {
    await this.connect();
    const list = Array.isArray(rows) ? rows : [rows];
    if (!list.length) return;
    const cols = Object.keys(list[0]);
    const conflictCols = String(conflict || "id").split(",").map((c) => c.trim()).filter(Boolean);
    const updates = cols.filter((c) => !conflictCols.includes(c));
    const params = [];
    const tuples = [];
    let idx = 1;
    for (const row of list) {
      const vals = [];
      for (const c of cols) {
        let v = row[c];
        if (v !== null && typeof v === "object") v = JSON.stringify(v);
        params.push(v === undefined ? null : v);
        vals.push(`$${idx++}`);
      }
      tuples.push(`(${vals.join(",")})`);
    }
    const q = (c) => `"${String(c).replace(/"/g, '""')}"`;
    const sql = `INSERT INTO public.${q(table)} (${cols.map(q).join(",")}) VALUES ${tuples.join(",")} ` +
      `ON CONFLICT (${conflictCols.map(q).join(",")}) ` +
      (updates.length ? `DO UPDATE SET ${updates.map((c) => `${q(c)} = EXCLUDED.${q(c)}`).join(",")}` : "DO NOTHING");
    await this.pool.query(sql, params);
  }
  async count(table) {
    await this.connect();
    const r = await this.pool.query(`SELECT count(*)::int AS n FROM public."${String(table).replace(/"/g, '""')}"`);
    return Number(r.rows?.[0]?.n || 0);
  }
  async fetchRows(table, query = "") {
    await this.connect();
    return [];
  }
  async deleteWhere(table, filter) {}
  async close() {
    if (this.pool) await this.pool.end();
    this.pool = null;
  }
}

export function parseArgs(argv) {
  const args = { dryRun: false, migrate: false, verify: false, cleanup: false, backup: false, vacuum: false, json: false, cutover: false, entity: [], batchSize: 0 };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--dry-run") args.dryRun = true;
    else if (a === "--migrate") args.migrate = true;
    else if (a === "--verify") args.verify = true;
    else if (a === "--cleanup") args.cleanup = true;
    else if (a === "--backup") args.backup = true;
    else if (a === "--vacuum") args.vacuum = true;
    else if (a === "--json") args.json = true;
    else if (a === "--cutover") args.cutover = true;
    else if (a === "--entity") args.entity.push(argv[++i]);
    else if (a === "--batch-size") args.batchSize = Math.max(1, Number(argv[++i]) || 100);
  }
  return args;
}

function metaGet(db, key) { const row = db.prepare("SELECT value FROM _meta WHERE key = ?").get(key); return row ? row.value : null; }
function metaSet(db, key, value) { db.prepare("INSERT INTO _meta(key, value) VALUES(?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(key, String(value)); }
function dbPath() {
  const dir = process.env.DATA_DIR && fs.existsSync(process.env.DATA_DIR) ? process.env.DATA_DIR : path.join(os.homedir(), ".9router");
  return path.join(dir, "db", "data.sqlite");
}

export async function runMigration(args) {
  const startedAt = nowIso();
  const summary = { mode: args.dryRun ? "dry-run" : args.cleanup ? "cleanup" : args.verify ? "verify" : "migrate", ok: true, startedAt, finishedAt: null, entities: {}, sqlite: {}, errors: [] };
  const target = process.env.DATABASE_URL ? new PgTarget() : new SupaTarget();
  if (!target.ok()) throw new Error("Missing DATABASE_URL or JEV_SUPABASE_URL/JEV_SUPABASE_SECRET_KEY");
  if (target.connect) await target.connect();
  const sqliteFile = dbPath();
  const db = new Database(sqliteFile, { readonly: args.dryRun, fileMustExist: true });
  let instanceIdCache = null;
  const ctx = { instanceId: async () => {
    if (!instanceIdCache) {
      let raw = "";
      try { raw = fs.readFileSync(path.join(path.dirname(path.dirname(sqliteFile)), "machine-id"), "utf8").trim(); } catch {}
      if (!raw) raw = os.hostname();
      instanceIdCache = crypto.createHash("sha256").update(raw + "endpoint-proxy-salt").digest("hex").substring(0, 16);
    }
    return instanceIdCache;
  } };
  const selected = args.entity.length ? args.entity : MIGRATION_ENTITIES;
  const prevSummary = parseJson(metaGet(db, "heavyMigration:summary"), {});
  const migrationEntities = { ...(prevSummary.entities || {}) };

  if (args.cleanup) {
    const last = parseJson(metaGet(db, "heavyMigration:summary"), {});
    if (last.status !== "verified") throw new Error("cleanup requires heavyMigration status=verified");
    if (!args.backup) throw new Error("cleanup requires --backup");
  }
  if (args.backup && args.cleanup) {
    const backup = `${sqliteFile}.bak-${startedAt.replace(/[:.]/g, "-")}`;
    fs.copyFileSync(sqliteFile, backup);
    summary.backup = backup;
  }
  summary.sqlite.bytesBefore = fs.statSync(sqliteFile).size;

  for (const name of selected) {
    const ent = SUPABASE_ENTITIES[name];
    if (!ent) { summary.errors.push(`unknown entity ${name}`); summary.ok = false; continue; }
    try {
      const rawRows = db.prepare(`SELECT * FROM "${ent.sqlite}"`).all();
      if (name === "lifetimeCounter") continue;
      const rows = ent.select ? ent.select(rawRows) : rawRows;
      const entStat = { sourceRows: rawRows.length, copied: 0, skipped: 0, failed: 0, verified: false };
      if (args.cleanup || args.verify) {
        // verification/cleanup handled below
      }
      const doCopy = !args.dryRun && !args.cleanup && (!args.verify || args.migrate);
      if (doCopy) {
        const isPgTarget = Boolean(process.env.DATABASE_URL);
        const batchSize = args.batchSize || (isPgTarget
          ? (name === "requestDetails" ? 5 : name === "modelAgentRuns" ? 100 : name === "jevLogs" ? 50 : name === "comboTraces" ? 100 : 1000)
          : (name === "requestDetails" ? 1 : name === "modelAgentRuns" ? 25 : name === "jevLogs" ? 20 : name === "comboTraces" ? 100 : 500));
        const batches = [];
        for (let i = 0; i < rows.length; i += batchSize) batches.push(rows.slice(i, i + batchSize));
        const workers = Math.max(1, Number(process.env.MIGRATE_CONCURRENCY || (isPgTarget ? 4 : 2)));
        await runPool(batches, workers, async (batch, bi) => {
          const mapped = await Promise.all(batch.map((r) => ent.map(r, ctx)));
          await target.upsert(ent.table, mapped, ent.conflict);
          entStat.copied += batch.length;
          if (bi % 5 === 0 || bi === batches.length - 1) console.error(`[migrate] ${name} batch ${bi + 1}/${batches.length} (~${entStat.copied}/${rows.length})`);
        });
      } else if (args.dryRun) {
        entStat.wouldCopy = rows.length;
      }
      if (name === "usageHistory") {
        // lifetime counter from SQLite _meta
        const lifetime = metaGet(db, "totalRequestsLifetime");
        if (lifetime != null && !args.dryRun && (!args.cleanup && !args.verify)) {
          await target.upsert("app_meta", { key: "totalRequestsLifetime", value: String(lifetime) }, "key");
        }
      }
      if (args.verify || args.cleanup) {
        const remoteCount = await target.count(ent.table);
        entStat.remoteCount = remoteCount;
        entStat.verified = remoteCount >= (name === "comboTraces" ? Math.min(rawRows.length, 100) : (ent.select ? rows.length : rawRows.length));
        if (!entStat.verified) summary.ok = false;
      }
      if (args.cleanup) {
        if (!entStat.verified) throw new Error(`entity ${name} not verified`);
        db.prepare(`DELETE FROM "${ent.sqlite}"`).run();
        entStat.cleaned = true;
      }
      if (args.cleanup && name === "comboTraces") {
        // keep DB consistent
      }
      summary.entities[name] = entStat;
      migrationEntities[name] = entStat;
    } catch (err) {
      summary.ok = false;
      summary.errors.push(`${name}: ${err.message}`);
      summary.entities[name] = summary.entities[name] || { failed: true, error: err.message };
    }
  }

  // kv expired thought signatures prune (cleanup-only)
  if (args.cleanup) {
    try {
      const exists = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='kv'").get();
      if (exists) {
        const now = Date.now();
        const rows = db.prepare("SELECT key, value FROM kv WHERE scope = 'gemini_thought_signatures'").all();
        let removed = 0;
        for (const r of rows) {
          const v = parseJson(r.value, {});
          if (v.expiresAt && v.expiresAt <= now) { db.prepare("DELETE FROM kv WHERE scope='gemini_thought_signatures' AND key=?").run(r.key); removed++; }
        }
        summary.kvExpiredPruned = removed;
      }
    } catch (err) { summary.errors.push(`kv cleanup: ${err.message}`); summary.ok = false; }
  }

  if (args.vacuum) {
    if (!args.cleanup) throw new Error("vacuum requires --cleanup");
    try { db.pragma("wal_checkpoint(TRUNCATE)"); } catch {}
    db.exec("VACUUM");
    summary.sqlite.vacuumed = true;
  }

  const finalSummary = { status: args.verify ? "verified" : args.cleanup ? "cleaned" : args.dryRun ? "dry_run" : "migrated", lastRunAt: startedAt, lastVerifyAt: args.verify ? nowIso() : prevSummary.lastVerifyAt || null, entities: migrationEntities, updatedAt: nowIso() };
  if (!args.dryRun) metaSet(db, "heavyMigration:summary", JSON.stringify(finalSummary));
  summary.finishedAt = nowIso();
  try { summary.sqlite.bytesAfter = fs.statSync(sqliteFile).size; } catch {}
  db.close();
  await target.close?.();
  return summary;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const summary = await runMigration(args);
  if (args.json) console.log(JSON.stringify(summary, null, 2));
  else {
    console.log(`mode=${summary.mode} ok=${summary.ok}`);
    for (const [k, v] of Object.entries(summary.entities)) console.log(` ${k}:`, JSON.stringify(v));
    if (summary.errors.length) console.error(summary.errors.join("\n"));
  }
  if (!summary.ok) process.exitCode = 1;
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname)) {
  main().catch((err) => { console.error(err.message); process.exitCode = 1; });
}
