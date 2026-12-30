import { getMeta, setMeta } from "../helpers/metaStore.js";

const KEY = "heavyMigration:summary";

export async function setMigrationStatus(status, details = {}) {
  const payload = { status, ...details, updatedAt: new Date().toISOString() };
  await setMeta(KEY, JSON.stringify(payload));
  return payload;
}

export async function getMigrationStatus() {
  try {
    const raw = await getMeta(KEY, null);
    if (!raw) return { status: "not_started", lastRunAt: null, lastVerifyAt: null, entities: {} };
    const parsed = JSON.parse(raw);
    return {
      status: parsed.status || "not_started",
      lastRunAt: parsed.lastRunAt || parsed.updatedAt || null,
      lastVerifyAt: parsed.lastVerifyAt || null,
      entities: parsed.entities || {},
      ...parsed,
    };
  } catch {
    return { status: "not_started", lastRunAt: null, lastVerifyAt: null, entities: {} };
  }
}
