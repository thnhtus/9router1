# Data Model: Supabase Free Tier Utilization

**Feature**: `052-supabase-free-tier-utilization`
**Date**: 2026-12-30

## 1. Supabase Storage Buckets (Private)

### Bucket `archives` (soft cap `700 MB`, hard cap `850 MB`, max file `25 MB` gzip)
- `public`: `false`
- Allowed MIME types: `application/gzip`, `application/octet-stream`
- Default thresholds: `ARCHIVE_AFTER_DAYS=7`, `ARCHIVE_BATCH_ROWS=200`, `ARCHIVE_MAX_FILE_MB=25` (dưới trần `50 MB`/file của Supabase Free).
- Object key layout:
  ```text
  archives/
  ├── requestDetails/YYYY/MM/DD/<minTs>-<maxTs>-<shortHash>.jsonl.gz
  ├── modelAgentRuns/YYYY/MM/DD/<minTs>-<maxTs>-<shortHash>.jsonl.gz
  └── jevLogs/YYYY/MM/DD/<minTs>-<maxTs>-<shortHash>.jsonl.gz
  ```
- Format mỗi dòng trong `.jsonl.gz`: JSON object đầy đủ của 1 row SQLite (giữ nguyên `id` và timestamp ISO để restore/dedupe dễ dàng).

### Bucket `backups` (keep latest `7` objects)
- `public`: `false`
- Object key layout:
  ```text
  backups/YYYY/MM/DD/data-<isoTimestamp>.json.gz      # redacted (khi không có ENC_KEY; chặn auto importDb)
  backups/YYYY/MM/DD/data-<isoTimestamp>.json.gz.enc  # AES-256-GCM (khi có SUPABASE_BACKUP_ENC_KEY)
  ```
- Format `.enc`: `[12-byte IV][16-byte Auth Tag][ciphertext]` (AES-256-GCM, key = SHA-256 của `SUPABASE_BACKUP_ENC_KEY`).
- Secret fields redacted khi không có `SUPABASE_BACKUP_ENC_KEY`: `providerConnections` token/key fields, `apiKeys.key`, `settings.password`, `settings.oidcClientSecret`, `settings.mitmSudoEncrypted`. (`exportDb()` đã mặc định bỏ `mcpServers.secretsEncrypted`.)

---

## 2. Local SQLite Tracking Table (`storage_archives`)

Migration: `src/lib/db/migrations/023-storage-archives.js` (nối sau `022-combo-trace-repair-v2.js`).

Bảng nhỏ dùng để tra cứu on-demand mà **không** cần list/scan toàn bộ bucket trên Supabase (tiết kiệm `Egress` và latency):

```sql
CREATE TABLE IF NOT EXISTS storage_archives (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  bucket TEXT NOT NULL,
  object_path TEXT NOT NULL UNIQUE,
  entity TEXT NOT NULL,              -- requestDetails | modelAgentRuns | jevLogs | db_backup
  row_count INTEGER NOT NULL DEFAULT 0,
  min_ts TEXT,
  max_ts TEXT,
  raw_bytes INTEGER NOT NULL DEFAULT 0,
  gz_bytes INTEGER NOT NULL DEFAULT 0,
  sha256 TEXT NOT NULL,
  encrypted INTEGER NOT NULL DEFAULT 0,
  redacted INTEGER NOT NULL DEFAULT 0,
  local_pruned INTEGER NOT NULL DEFAULT 0, -- 1 chỉ sau khi đã DELETE xong trên SQLite
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_storage_archives_entity_ts ON storage_archives(entity, max_ts DESC);
```

---

## 3. Edge Function Contract: `maintenance-cleanup`

- **Path**: `POST /functions/v1/maintenance-cleanup`
- **Auth**: Header `x-cron-secret: <CRON_SECRET>` (401 nếu thiếu/sai)
- **Request Body** (tùy chọn):
  ```json
  {
    "dryRun": false,
    "triggerEventDays": 14,
    "alertDays": 14,
    "workflowRunDays": 14,
    "workflowRunMax": 500,
    "comboTraceMax": 100
  }
  ```
- **Response** (`200 OK`):
  ```json
  {
    "ok": true,
    "dryRun": false,
    "deleted": {
      "agent_workflow_trigger_events": 1240,
      "delegation_alerts": 18,
      "agent_workflow_runs": 12,
      "combo_traces": 0
    },
    "dbSizeBytes": 62914560,
    "checkedAt": "2026-12-30T07:30:00.000Z"
  }
  ```

---

## 4. Edge Function Contract (Optional P3): `alert-forwarder`

- **Path**: `POST /functions/v1/alert-forwarder`
- **Auth**: Header `x-cron-secret: <CRON_SECRET>`
- **Request Body**:
  ```json
  {
    "id": "evt-123",
    "source": "jev_breaker_events | delegation_alerts",
    "severity": "warn | high | critical",
    "kind": "open | drop | alert",
    "summary": "human-readable message",
    "at": "2026-12-30T07:30:00.000Z"
  }
  ```
- **Secrets (Edge Function env)**: `ALERT_WEBHOOK_URL` (không bao giờ trả/log URL).
