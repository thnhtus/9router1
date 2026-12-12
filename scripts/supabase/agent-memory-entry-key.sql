-- Durable dedupe key for harness memory entries on Supabase.
--
-- The harness ingest retries the same memory write after a network error and
-- keeps metadata.entryKey as the idempotency key. Supabase cannot run this
-- automatically, so apply it by hand once in the SQL editor:
--
--   psql "$JEV_SUPABASE_DB_URL" -f scripts/supabase/agent-memory-entry-key.sql
--
-- Without it, ingest still skips duplicates inside one request but a retry
-- across requests can insert a second row.

-- Collapse pre-existing duplicates first: keep the oldest row per key.
DELETE FROM agent_memories a
USING agent_memories b
WHERE a.metadata->>'entryKey' IS NOT NULL
  AND a.metadata->>'entryKey' = b.metadata->>'entryKey'
  AND (a.created_at > b.created_at OR (a.created_at = b.created_at AND a.id > b.id));

CREATE UNIQUE INDEX IF NOT EXISTS idx_am_entry_key
  ON agent_memories ((metadata->>'entryKey'))
  WHERE metadata->>'entryKey' IS NOT NULL;
