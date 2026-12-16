import { getAdapter } from "../driver.js";
import { parseJson, stringifyJson } from "../helpers/jsonCol.js";
import { AI_PROVIDERS } from "@/shared/constants/providers.js";

const SCOPE = "disabledModels";

export async function getDisabledModels() {
  const db = await getAdapter();
  const rows = db.all(`SELECT key, value FROM kv WHERE scope = ?`, [SCOPE]);
  const out = {};
  for (const r of rows) out[r.key] = parseJson(r.value, []);
  return out;
}

export async function getDisabledByProvider(providerAlias) {
  const db = await getAdapter();
  const row = db.get(`SELECT value FROM kv WHERE scope = ? AND key = ?`, [SCOPE, providerAlias]);
  return row ? (parseJson(row.value, []) || []) : [];
}

// All prefixes a combo entry may use for this provider: its storage alias + provider id.
function providerPrefixKeys(providerAlias) {
  const keys = new Set([providerAlias]);
  for (const p of Object.values(AI_PROVIDERS)) {
    if (p.id === providerAlias || p.alias === providerAlias) {
      if (p.id) keys.add(p.id);
      if (p.alias) keys.add(p.alias);
    }
  }
  return keys;
}

// Cascade: a model disabled (removed) from a provider is also removed from every combo
// that references it. Combo-name references (no "/") and other providers stay untouched.
export function removeDisabledModelsFromCombos(db, providerAlias, modelIds) {
  const ids = new Set((modelIds || []).filter((id) => typeof id === "string" && id));
  if (!ids.size) return 0;
  const prefixKeys = providerPrefixKeys(providerAlias);
  const rows = db.all(`SELECT id, models FROM combos`);
  const now = new Date().toISOString();
  let removed = 0;
  for (const row of rows) {
    const models = parseJson(row.models, []);
    if (!Array.isArray(models) || models.length === 0) continue;
    const next = models.filter((entry) => {
      if (typeof entry !== "string") return true;
      const slash = entry.indexOf("/");
      if (slash <= 0) return true;
      if (!prefixKeys.has(entry.slice(0, slash))) return true;
      return !ids.has(entry.slice(slash + 1));
    });
    if (next.length === models.length) continue;
    db.run(`UPDATE combos SET models = ?, updatedAt = ? WHERE id = ?`, [stringifyJson(next), now, row.id]);
    removed += models.length - next.length;
  }
  return removed;
}

// Atomic read-merge-write inside a transaction (no JS yield mid-transaction).
export async function disableModels(providerAlias, ids) {
  if (!providerAlias || !Array.isArray(ids)) return;
  const db = await getAdapter();
  db.transaction(() => {
    const row = db.get(`SELECT value FROM kv WHERE scope = ? AND key = ?`, [SCOPE, providerAlias]);
    const current = row ? (parseJson(row.value, []) || []) : [];
    const cleanIds = ids.filter((id) => typeof id === "string" && id);
    const merged = [...new Set([...current.filter((id) => typeof id === "string" && id), ...cleanIds])];
    if (merged.length > 0) {
      db.run(
        `INSERT INTO kv(scope, key, value) VALUES(?, ?, ?) ON CONFLICT(scope, key) DO UPDATE SET value = excluded.value`,
        [SCOPE, providerAlias, stringifyJson(merged)]
      );
    }
    removeDisabledModelsFromCombos(db, providerAlias, cleanIds);
  });
}

export async function enableModels(providerAlias, ids) {
  if (!providerAlias) return;
  const db = await getAdapter();
  db.transaction(() => {
    if (!Array.isArray(ids) || ids.length === 0) {
      db.run(`DELETE FROM kv WHERE scope = ? AND key = ?`, [SCOPE, providerAlias]);
      return;
    }
    const row = db.get(`SELECT value FROM kv WHERE scope = ? AND key = ?`, [SCOPE, providerAlias]);
    const current = row ? (parseJson(row.value, []) || []) : [];
    const removeSet = new Set(ids);
    const next = current.filter((id) => !removeSet.has(id));
    if (next.length === 0) {
      db.run(`DELETE FROM kv WHERE scope = ? AND key = ?`, [SCOPE, providerAlias]);
    } else {
      db.run(
        `INSERT INTO kv(scope, key, value) VALUES(?, ?, ?) ON CONFLICT(scope, key) DO UPDATE SET value = excluded.value`,
        [SCOPE, providerAlias, stringifyJson(next)]
      );
    }
  });
}
