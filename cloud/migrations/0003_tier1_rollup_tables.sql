-- Migration: Tier 1 lightweight rollup/metrics tables for optional D1 offload
-- Column/table names match src/lib/db/storage/d1Remote.js (snake_case).

CREATE TABLE IF NOT EXISTS usage_daily (
  date_key TEXT PRIMARY KEY,
  data TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS jev_hourly (
  hour TEXT NOT NULL,
  combo_name TEXT NOT NULL DEFAULT '',
  total INTEGER NOT NULL DEFAULT 0,
  failed INTEGER NOT NULL DEFAULT 0,
  skipped INTEGER NOT NULL DEFAULT 0,
  latency_sum INTEGER NOT NULL DEFAULT 0,
  latency_n INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (hour, combo_name)
);

CREATE TABLE IF NOT EXISTS token_saver_hourly (
  hour TEXT NOT NULL,
  level TEXT NOT NULL DEFAULT '',
  total INTEGER NOT NULL DEFAULT 0,
  lossy_applied INTEGER NOT NULL DEFAULT 0,
  lossy_blocked INTEGER NOT NULL DEFAULT 0,
  lossy_off INTEGER NOT NULL DEFAULT 0,
  rtk_hits INTEGER NOT NULL DEFAULT 0,
  headroom_saved INTEGER NOT NULL DEFAULT 0,
  caveman INTEGER NOT NULL DEFAULT 0,
  pxpipe INTEGER NOT NULL DEFAULT 0,
  custom INTEGER NOT NULL DEFAULT 0,
  ponytail INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (hour, level)
);

CREATE TABLE IF NOT EXISTS mcp_call_hourly (
  hour TEXT NOT NULL,
  server TEXT NOT NULL,
  tool TEXT NOT NULL DEFAULT '',
  source TEXT NOT NULL DEFAULT 'hub',
  calls INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (hour, server, tool, source)
);

CREATE TABLE IF NOT EXISTS prompt_instruction_hourly (
  hour TEXT NOT NULL,
  instruction_id TEXT NOT NULL,
  total INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (hour, instruction_id)
);

CREATE TABLE IF NOT EXISTS skill_pick_hourly (
  hour TEXT NOT NULL,
  source TEXT NOT NULL DEFAULT '',
  skill TEXT NOT NULL DEFAULT '',
  picks INTEGER NOT NULL DEFAULT 0,
  requests INTEGER NOT NULL DEFAULT 0,
  with_skill INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (hour, source, skill)
);

CREATE TABLE IF NOT EXISTS combo_traces (
  id TEXT PRIMARY KEY,
  combo TEXT NOT NULL,
  strategy TEXT NOT NULL,
  status TEXT NOT NULL,
  cost REAL DEFAULT 0,
  attempts TEXT NOT NULL DEFAULT '[]',
  started_at INTEGER NOT NULL,
  ended_at INTEGER,
  level TEXT,
  level_source TEXT
);
