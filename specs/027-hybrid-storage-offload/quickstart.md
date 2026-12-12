# Quickstart — Hybrid Storage Offload

## 1. Bật offload

Set env (trong `.env.local` hoặc docker):

```bash
# Ưu tiên Postgres (full SQL)
DATABASE_URL=postgres://user:pass@host:5432/dbname

# Hoặc Supabase REST (không cần pg)
JEV_SUPABASE_URL=https://xxx.supabase.co
JEV_SUPABASE_SECRET_KEY=sb_secret_...
```

Restart 9router1. Health check:
```bash
curl -s http://127.0.0.1:20128/api/health | jq .storage
```

## 2. Migration schema trên Postgres/Supabase

Chạy SQL sau trên Postgres (psql) hoặc Supabase SQL Editor (idempotent, `CREATE TABLE IF NOT EXISTS`):

```sql
-- Heavy/append-only tables
CREATE TABLE IF NOT EXISTS "mcpCallHourly" (
  hour TEXT NOT NULL,
  server TEXT NOT NULL,
  tool TEXT NOT NULL DEFAULT '',
  calls INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (hour, server, tool)
);

CREATE TABLE IF NOT EXISTS "jevHourly" (
  hour TEXT NOT NULL,
  "comboName" TEXT NOT NULL DEFAULT '',
  total INTEGER NOT NULL DEFAULT 0,
  failed INTEGER NOT NULL DEFAULT 0,
  skipped INTEGER NOT NULL DEFAULT 0,
  "latencySum" INTEGER NOT NULL DEFAULT 0,
  "latencyN" INTEGER NOT NULL DEFAULT 0,
  "updatedAt" TEXT,
  PRIMARY KEY (hour, "comboName")
);

CREATE TABLE IF NOT EXISTS "jevBreakerEvents" (
  id SERIAL PRIMARY KEY,
  "instanceId" TEXT,
  "localId" INTEGER,
  at TEXT,
  kind TEXT,
  "failStreak" INTEGER,
  reason TEXT
);

CREATE TABLE IF NOT EXISTS "agentMemories" (
  id TEXT PRIMARY KEY,
  owner_type TEXT,
  owner_id TEXT,
  type TEXT,
  content TEXT,
  metadata JSONB,
  embedding TEXT,
  confidence DOUBLE PRECISION,
  importance DOUBLE PRECISION,
  version INTEGER,
  created_at TEXT,
  updated_at TEXT,
  last_accessed_at TEXT,
  expires_at TEXT
);

CREATE TABLE IF NOT EXISTS "codeModeRuns" (
  id TEXT PRIMARY KEY,
  "profileSlug" TEXT,
  status TEXT,
  "createdAt" TEXT
);

CREATE TABLE IF NOT EXISTS "usageHistory" (
  id TEXT PRIMARY KEY,
  endpoint TEXT,
  data JSONB
);

CREATE TABLE IF NOT EXISTS "usageDaily" (
  "dateKey" TEXT PRIMARY KEY,
  data JSONB
);
```

## 3. Verify offload

```bash
# Generate traffic
for i in $(seq 1 100); do curl -s http://127.0.0.1:20128/mcp -H 'Content-Type: application/json' -d '{"jsonrpc":"2.0","id":1,"method":"tools/list","params":{}}' >/dev/null; done

# Check SQLite size
ls -lh ~/.9router/data.sqlite

# Check Postgres/Supabase
curl -s "$JEV_SUPABASE_URL/rest/v1/mcp_call_hourly?select=*&limit=5" \
  -H "apikey: $JEV_SUPABASE_SECRET_KEY" -H "Authorization: Bearer $JEV_SUPABASE_SECRET_KEY"
```

## 4. Fallback test

Tắt env vars → restart → health endpoint phải báo `sqlite` cho mọi heavy table; request vẫn thành công.

## 5. Rollback

Xóa env vars → restart. SQLite vẫn giữ full data (fallback). Postgres/Supabase data là mirror, không mất SQLite.
