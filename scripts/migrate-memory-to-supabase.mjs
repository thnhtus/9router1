// One-way copy of agentMemories from SQLite into the Supabase `agent_memories`
// table over PostgREST. Idempotent: rows are upserted by id, so re-running
// refreshes existing rows instead of duplicating them.
//
//   node scripts/migrate-memory-to-supabase.mjs
//
// Env: JEV_SUPABASE_URL + JEV_SUPABASE_SECRET_KEY (loaded from .env / .env.local
// in cwd if not already present). DATA_DIR selects the SQLite data dir;
// defaults to ~/.9router.
import Database from "better-sqlite3";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";

function loadEnvFile(file) {
  if (!fs.existsSync(file)) return;
  for (const line of fs.readFileSync(file, "utf8").split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (m && !process.env[m[1]]) process.env[m[1]] = m[2].replace(/^"|"$/g, "");
  }
}
loadEnvFile(path.join(process.cwd(), ".env"));
loadEnvFile(path.join(process.cwd(), ".env.local"));

const url = (process.env.JEV_SUPABASE_URL || "").replace(/\/$/, "");
const key = process.env.JEV_SUPABASE_SECRET_KEY;
if (!url || !key) { console.error("Missing JEV_SUPABASE_URL/KEY"); process.exit(1); }

const dataDir = process.env.DATA_DIR && fs.existsSync(process.env.DATA_DIR) ? process.env.DATA_DIR : path.join(os.homedir(), ".9router");
const dbPath = path.join(dataDir, "db", "data.sqlite");
console.log("Reading", dbPath);
function safeParse(s, fallback) {
  if (!s) return fallback;
  try { return JSON.parse(s); } catch { return fallback; }
}

const headers = {
  apikey: key,
  Authorization: `Bearer ${key}`,
  "Content-Type": "application/json",
};

async function countRemote() {
  const res = await fetch(`${url}/rest/v1/agent_memories?select=id&limit=1`, {
    headers: { ...headers, Prefer: "count=exact" },
  });
  if (!res.ok) throw new Error(`Supabase count failed: HTTP ${res.status} ${(await res.text()).slice(0, 200)}`);
  const range = res.headers.get("content-range") || "*/0";
  return Number(range.split("/").pop()) || 0;
}

const db = new Database(dbPath, { readonly: true });
const rows = db.prepare("SELECT * FROM agentMemories").all();
db.close();
console.log("rows:", rows.length);

const objects = rows.map((r) => ({
  id: r.id,
  owner_type: r.ownerType,
  owner_id: r.ownerId,
  type: r.type,
  content: r.content,
  metadata: safeParse(r.metadata, {}),
  // pgvector accepts the SQLite JSON text form ("[1,0]") via PostgREST.
  embedding: r.embedding || null,
  confidence: r.confidence,
  importance: r.importance,
  version: r.version,
  created_at: r.createdAt,
  updated_at: r.updatedAt,
  last_accessed_at: r.lastAccessedAt || null,
  expires_at: r.expiresAt || null,
}));

const before = await countRemote();
let ok = 0, fail = 0;
const BATCH = 100;
async function send(batch, resolution) {
  const res = await fetch(`${url}/rest/v1/agent_memories?on_conflict=id`, {
    method: "POST",
    headers: { ...headers, Prefer: `resolution=${resolution},return=minimal` },
    body: JSON.stringify(batch),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status} ${(await res.text()).slice(0, 300)}`);
}
for (let i = 0; i < objects.length; i += BATCH) {
  const batch = objects.slice(i, i + BATCH);
  try {
    await send(batch, "merge-duplicates");
    ok += batch.length;
  } catch (err) {
    // A unique-key collision (entryKey) aborts the whole batch; fall back to
    // per-row ignore-duplicates and report the failing rows.
    for (const row of batch) {
      try {
        const res = await fetch(`${url}/rest/v1/agent_memories`, {
          method: "POST",
          headers: { ...headers, Prefer: "resolution=ignore-duplicates,return=minimal" },
          body: JSON.stringify(row),
        });
        if (res.ok) ok++;
        else { fail++; console.error(row.id, res.status, (await res.text()).slice(0, 200)); }
      } catch (e) { fail++; console.error(row.id, e.message); }
    }
  }
}
const after = await countRemote();
console.log(`done: ok=${ok} fail=${fail} remote_count ${before} -> ${after}`);
