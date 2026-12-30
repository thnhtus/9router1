-- Migration: Split provider connections out of machines.data JSON blob
-- and add lightweight hourly usage rollup table for Cloudflare Worker.

CREATE TABLE IF NOT EXISTS machine_providers (
  machineId TEXT NOT NULL,
  connectionId TEXT NOT NULL,
  data TEXT NOT NULL,
  updatedAt TEXT NOT NULL,
  PRIMARY KEY (machineId, connectionId)
);

CREATE INDEX IF NOT EXISTS idx_machine_providers_updatedAt ON machine_providers(updatedAt);
CREATE INDEX IF NOT EXISTS idx_machine_providers_machineId ON machine_providers(machineId);

CREATE TABLE IF NOT EXISTS usage_hourly (
  machineId TEXT NOT NULL,
  bucketHour TEXT NOT NULL,
  provider TEXT NOT NULL,
  model TEXT NOT NULL,
  requests INTEGER NOT NULL DEFAULT 0,
  errors INTEGER NOT NULL DEFAULT 0,
  promptTokens INTEGER NOT NULL DEFAULT 0,
  completionTokens INTEGER NOT NULL DEFAULT 0,
  updatedAt TEXT NOT NULL,
  PRIMARY KEY (machineId, bucketHour, provider, model)
);

CREATE INDEX IF NOT EXISTS idx_usage_hourly_bucket ON usage_hourly(bucketHour);
CREATE INDEX IF NOT EXISTS idx_usage_hourly_machine_bucket ON usage_hourly(machineId, bucketHour);
