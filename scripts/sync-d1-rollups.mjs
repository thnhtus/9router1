#!/usr/bin/env node
// Sync lightweight, non-secret Tier 1 rollup/metrics tables from local SQLite
// to Cloudflare D1 (`proxy-db`).
//
// Usage:
//   node scripts/sync-d1-rollups.mjs --dry-run
//   node scripts/sync-d1-rollups.mjs --dump-sql ./rollups.sql
//   CLOUDFLARE_ACCOUNT_ID=... CLOUDFLARE_D1_DATABASE_ID=... CLOUDFLARE_API_TOKEN=... \
//     node scripts/sync-d1-rollups.mjs

import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { DatabaseSync } from "node:sqlite";

const DATA_DIR = process.env.DATA_DIR || path.join(os.homedir(), ".9router-dev");
const DB_PATH = process.env.SQLITE_DB_PATH || path.join(DATA_DIR, "db", "data.sqlite");

const TABLES = [
  {
    local: "usageDaily",
    remote: "usage_daily",
    conflict: ["date_key"],
    filter: { col: "dateKey", kind: "date" },
    cols: [
      ["dateKey", "date_key"],
      ["data", "data"],
    ],
  },
  {
    local: "jevHourly",
    remote: "jev_hourly",
    conflict: ["hour", "combo_name"],
    filter: { col: "hour", kind: "iso" },
    cols: [
      ["hour", "hour"],
      ["comboName", "combo_name"],
      ["total", "total"],
      ["failed", "failed"],
      ["skipped", "skipped"],
      ["latencySum", "latency_sum"],
      ["latencyN", "latency_n"],
    ],
  },
  {
    local: "tokenSaverHourly",
    remote: "token_saver_hourly",
    conflict: ["hour", "level"],
    filter: { col: "hour", kind: "iso" },
    cols: [
      ["hour", "hour"],
      ["level", "level"],
      ["total", "total"],
      ["lossyApplied", "lossy_applied"],
      ["lossyBlocked", "lossy_blocked"],
      ["lossyOff", "lossy_off"],
      ["rtkHits", "rtk_hits"],
      ["headroomSaved", "headroom_saved"],
      ["caveman", "caveman"],
      ["pxpipe", "pxpipe"],
      ["custom", "custom"],
      ["ponytail", "ponytail"],
    ],
  },
  {
    local: "mcpCallHourly",
    remote: "mcp_call_hourly",
    conflict: ["hour", "server", "tool", "source"],
    filter: { col: "hour", kind: "iso" },
    cols: [
      ["hour", "hour"],
      ["server", "server"],
      ["tool", "tool"],
      ["source", "source"],
      ["calls", "calls"],
    ],
  },
  {
    local: "promptInstructionHourly",
    remote: "prompt_instruction_hourly",
    conflict: ["hour", "instruction_id"],
    filter: { col: "hour", kind: "iso" },
    cols: [
      ["hour", "hour"],
      ["instructionId", "instruction_id"],
      ["total", "total"],
    ],
  },
  {
    local: "skillPickHourly",
    remote: "skill_pick_hourly",
    conflict: ["hour", "source", "skill"],
    filter: { col: "hour", kind: "iso" },
    cols: [
      ["hour", "hour"],
      ["source", "source"],
      ["skill", "skill"],
      ["picks", "picks"],
      ["requests", "requests"],
      ["withSkill", "with_skill"],
    ],
  },
  {
    local: "comboTraces",
    remote: "combo_traces",
    conflict: ["id"],
    filter: { col: "startedAt", kind: "ms" },
    cols: [
      ["id", "id"],
      ["combo", "combo"],
      ["strategy", "strategy"],
      ["status", "status"],
      ["cost", "cost"],
      ["attempts", "attempts"],
      ["startedAt", "started_at"],
      ["endedAt", "ended_at"],
      ["level", "level"],
      ["levelSource", "level_source"],
    ],
  },
];

function sqlLiteral(v) {
  if (v === null || v === undefined) return "NULL";
  if (typeof v === "number") return Number.isFinite(v) ? String(v) : "NULL";
  if (typeof v === "boolean") return v ? "1" : "0";
  return `'${String(v).replaceAll("'", "''")}'`;
}

const MAX_SQL_CHUNK_BYTES = 60_000; // stay well below D1's 100 KB SQL statement limit

function splitUtf8Chunks(str, maxChars = 40_000) {
  const chunks = [];
  for (let i = 0; i < str.length; i += maxChars) {
    chunks.push(str.slice(i, i + maxChars));
  }
  return chunks;
}

function buildUpsertStatements(spec, row) {
  const remoteCols = spec.cols.map(([, r]) => r);
  const fullSql = buildUpsertStatement(spec, row);
  if (Buffer.byteLength(fullSql, "utf8") <= MAX_SQL_CHUNK_BYTES) {
    return [fullSql];
  }

  // Only split single-PK tables with a large `data` TEXT column (e.g. usage_daily)
  if (spec.conflict.length === 1 && spec.cols.some(([l, r]) => r === "data" && typeof row[l] === "string")) {
    const [pkLocal, pkRemote] = spec.cols.find(([, r]) => r === spec.conflict[0]);
    const [dataLocal] = spec.cols.find(([, r]) => r === "data");
    const chunks = splitUtf8Chunks(row[dataLocal], 40_000);
    const stmts = [
      `INSERT INTO ${spec.remote} (${pkRemote}, data) VALUES (${sqlLiteral(row[pkLocal])}, ${sqlLiteral(chunks[0])}) ON CONFLICT(${pkRemote}) DO UPDATE SET data = excluded.data;`,
    ];
    for (let i = 1; i < chunks.length; i++) {
      stmts.push(
        `UPDATE ${spec.remote} SET data = data || ${sqlLiteral(chunks[i])} WHERE ${pkRemote} = ${sqlLiteral(row[pkLocal])};`
      );
    }
    return stmts;
  }

  return [fullSql];
}

function buildUpsertStatement(spec, row) {
  const remoteCols = spec.cols.map(([, r]) => r);
  const values = spec.cols.map(([l]) => sqlLiteral(row[l]));
  const updates = remoteCols
    .filter((c) => !spec.conflict.includes(c))
    .map((c) => `${c} = excluded.${c}`);
  const onConflict = updates.length
    ? `ON CONFLICT(${spec.conflict.join(", ")}) DO UPDATE SET ${updates.join(", ")}`
    : `ON CONFLICT(${spec.conflict.join(", ")}) DO NOTHING`;
  return `INSERT INTO ${spec.remote} (${remoteCols.join(", ")}) VALUES (${values.join(", ")}) ${onConflict};`;
}

async function postD1Query(accountId, dbId, apiToken, sql) {
  const url = `https://api.cloudflare.com/client/v4/accounts/${accountId}/d1/database/${dbId}/query`;
  const res = await fetch(url, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${apiToken}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ sql }),
    signal: AbortSignal.timeout(60_000),
  });
  if (!res.ok) {
    throw new Error(`D1 HTTP ${res.status}: ${(await res.text().catch(() => "")).slice(0, 200)}`);
  }
  const body = await res.json();
  if (!body?.success) {
    throw new Error(`D1 API error: ${body?.errors?.[0]?.message || "unknown"}`);
  }
  return body;
}

const args = process.argv.slice(2);
const dryRun = args.includes("--dry-run");
const dumpIdx = args.indexOf("--dump-sql");
const dumpPath = dumpIdx >= 0 ? args[dumpIdx + 1] : null;
const sinceIdx = args.indexOf("--since-hours");
const sinceHoursRaw = sinceIdx >= 0 ? Number(args[sinceIdx + 1]) : null;
const sinceHours = Number.isFinite(sinceHoursRaw) && sinceHoursRaw > 0 ? sinceHoursRaw : null;
const cutoffMs = sinceHours ? Date.now() - sinceHours * 3600_000 : null;
const cutoffIso = cutoffMs !== null ? new Date(cutoffMs).toISOString() : null;
const cutoffDate = cutoffIso ? cutoffIso.slice(0, 10) : null;
const batchSize = Math.max(1, Number(process.env.D1_SYNC_BATCH_SIZE || 25));

function selectRows(db, spec) {
  if (!sinceHours || !spec.filter) {
    return db.prepare(`SELECT * FROM "${spec.local}"`).all();
  }
  const { col, kind } = spec.filter;
  const cutoff = kind === "ms" ? cutoffMs : kind === "date" ? cutoffDate : cutoffIso;
  return db.prepare(`SELECT * FROM "${spec.local}" WHERE "${col}" >= ?`).all(cutoff);
}

const db = new DatabaseSync(DB_PATH, { readOnly: true });

if (dumpPath) {
  fs.mkdirSync(path.dirname(path.resolve(dumpPath)), { recursive: true });
  const fd = fs.openSync(dumpPath, "w");
  let totalRows = 0;
  try {
    for (const spec of TABLES) {
      const rows = selectRows(db, spec);
      for (const row of rows) {
        for (const stmt of buildUpsertStatements(spec, row)) {
          fs.writeSync(fd, stmt + "\n");
        }
      }
      totalRows += rows.length;
      console.log(`[DUMP] ${spec.local} -> ${spec.remote}: ${rows.length} rows`);
    }
  } finally {
    fs.closeSync(fd);
  }
  const stat = fs.statSync(dumpPath);
  const modeLabel = sinceHours ? `since=${sinceHours}h` : "full";
  console.log(`[DUMP] Done (${modeLabel}): ${totalRows} rows -> ${dumpPath} (${(stat.size / 1024).toFixed(1)} KB)`);
  process.exit(0);
}

if (dryRun) {
  let totalRows = 0;
  let totalBytes = 0;
  for (const spec of TABLES) {
    const rows = selectRows(db, spec);
    const bytes = Buffer.byteLength(JSON.stringify(rows), "utf8");
    totalRows += rows.length;
    totalBytes += bytes;
    console.log(`[DRY-RUN] ${spec.local} -> ${spec.remote}: ${rows.length} rows (${(bytes / 1024).toFixed(1)} KB)`);
  }
  const modeLabel = sinceHours ? `since=${sinceHours}h` : "full";
  console.log(`[DRY-RUN] Total (${modeLabel}): ${totalRows} rows (${(totalBytes / 1024).toFixed(1)} KB) from ${DB_PATH}`);
  process.exit(0);
}

const accountId = (process.env.CLOUDFLARE_ACCOUNT_ID || "").trim();
const dbId = (process.env.CLOUDFLARE_D1_DATABASE_ID || "").trim();
const apiToken = (process.env.CLOUDFLARE_API_TOKEN || "").trim();
if (!accountId || !dbId || !apiToken) {
  console.error(
    "Missing CLOUDFLARE_ACCOUNT_ID, CLOUDFLARE_D1_DATABASE_ID, or CLOUDFLARE_API_TOKEN.\n" +
      "Use --dry-run to inspect or --dump-sql <file> to export for `npx wrangler d1 execute proxy-db --remote --file=<file>`."
  );
  process.exit(1);
}

let grandTotal = 0;
for (const spec of TABLES) {
  const rows = selectRows(db, spec);
  const effectiveBatch = spec.local === "usageDaily" || spec.local === "comboTraces" ? 5 : batchSize;
  let sent = 0;
  for (let i = 0; i < rows.length; i += effectiveBatch) {
    const chunk = rows.slice(i, i + effectiveBatch);
    const sql = chunk.map((r) => buildUpsertStatement(spec, r)).join("\n");
    await postD1Query(accountId, dbId, apiToken, sql);
    sent += chunk.length;
    process.stdout.write(`\r[SYNC] ${spec.remote}: ${sent}/${rows.length}`);
  }
  console.log(`\r[SYNC] ${spec.remote}: ${sent}/${rows.length} done`);
  grandTotal += sent;
}
console.log(`[SYNC] Completed: ${grandTotal} rows synced to D1 database ${dbId}`);
