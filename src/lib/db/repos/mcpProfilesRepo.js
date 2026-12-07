import { v4 as uuidv4 } from "uuid";
import { getAdapter } from "../driver.js";
import { parseJson, stringifyJson } from "../helpers/jsonCol.js";
import { validateSlug, normalizeToolFilter } from "./mcpServersRepo.js";
import { normalizeCodeModeConfig } from "../../mcp/codeMode/limits.js";
import { normalizeScopePolicy } from "../../mcp/scopePolicy.js";

const TABLE = "mcpProfiles";
const now = () => new Date().toISOString();

function normalizeServerRules(rules) {
  if (!Array.isArray(rules)) return [];
  const seen = new Set();
  const out = [];
  for (const r of rules) {
    if (!r || typeof r !== "object" || typeof r.serverId !== "string" || !r.serverId.trim()) continue;
    const serverId = r.serverId.trim();
    if (seen.has(serverId)) continue;
    seen.add(serverId);
    const entry = {
      serverId,
      enabled: r.enabled !== false,
    };
    if (r.toolFilter && typeof r.toolFilter === "object") {
      entry.toolFilter = normalizeToolFilter(r.toolFilter);
    }
    out.push(entry);
  }
  return out;
}

function assertCodeModeShape(value) {
  if (value === undefined) return;
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("Invalid codeMode config: must be an object");
  }
}

function rowToProfile(row) {
  if (!row) return null;
  return {
    id: row.id,
    slug: row.slug,
    name: row.name,
    description: row.description || "",
    serverRules: normalizeServerRules(parseJson(row.serverRules, [])),
    codeMode: normalizeCodeModeConfig(parseJson(row.codeMode, {})),
    scopePolicy: normalizeScopePolicy(parseJson(row.scopePolicy, {})),
    isDefault: Boolean(row.isDefault),
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

export async function ensureDefaultMcpProfile() {
  const db = await getAdapter();
  const existing = db.get(`SELECT * FROM ${TABLE} WHERE slug = 'default' OR isDefault = 1 ORDER BY isDefault DESC LIMIT 1`);
  if (existing) return rowToProfile(existing);

  const id = uuidv4();
  const ts = now();
  db.run(
    `INSERT INTO ${TABLE}(id, slug, name, description, serverRules, isDefault, createdAt, updatedAt)
     VALUES(?, 'default', 'Default (All Enabled)', 'Exposes all enabled MCP servers unless overridden.', '[]', 1, ?, ?)`,
    [id, ts, ts]
  );
  return rowToProfile(db.get(`SELECT * FROM ${TABLE} WHERE id = ?`, [id]));
}

export async function listMcpProfiles() {
  await ensureDefaultMcpProfile();
  const db = await getAdapter();
  const rows = db.all(`SELECT * FROM ${TABLE} ORDER BY isDefault DESC, createdAt ASC`);
  return rows.map(rowToProfile);
}

export async function getMcpProfileById(id) {
  const db = await getAdapter();
  return rowToProfile(db.get(`SELECT * FROM ${TABLE} WHERE id = ?`, [id]));
}

export async function getMcpProfileBySlug(slug) {
  if (!slug || slug === "default") {
    return ensureDefaultMcpProfile();
  }
  const db = await getAdapter();
  return rowToProfile(db.get(`SELECT * FROM ${TABLE} WHERE slug = ?`, [String(slug).toLowerCase()]));
}

export async function createMcpProfile(data) {
  await ensureDefaultMcpProfile();
  const db = await getAdapter();
  const slug = String(data.slug || "").trim().toLowerCase();
  validateSlug(slug);

  const existing = db.get(`SELECT id FROM ${TABLE} WHERE slug = ?`, [slug]);
  if (existing) throw new Error(`MCP profile "${slug}" already exists`);

  const name = String(data.name || slug).trim();
  if (!name) throw new Error("Profile name is required");

  const id = uuidv4();
  const ts = now();
  const rules = normalizeServerRules(data.serverRules);
  assertCodeModeShape(data.codeMode);
  const nextScopePolicy = normalizeScopePolicy(data.scopePolicy, { strict: true });
  db.run(
    `INSERT INTO ${TABLE}(id, slug, name, description, serverRules, codeMode, scopePolicy, isDefault, createdAt, updatedAt)
     VALUES(?, ?, ?, ?, ?, ?, ?, 0, ?, ?)`,
    [id, slug, name, String(data.description || "").trim(), stringifyJson(rules), stringifyJson(normalizeCodeModeConfig(data.codeMode)), stringifyJson(nextScopePolicy), ts, ts]
  );
  return getMcpProfileById(id);
}

export async function updateMcpProfile(id, data) {
  const db = await getAdapter();
  const existing = db.get(`SELECT * FROM ${TABLE} WHERE id = ?`, [id]);
  if (!existing) return null;

  let nextSlug = existing.slug;
  if (data.slug !== undefined && !existing.isDefault) {
    nextSlug = String(data.slug).trim().toLowerCase();
    validateSlug(nextSlug);
    if (nextSlug !== existing.slug) {
      const clash = db.get(`SELECT id FROM ${TABLE} WHERE slug = ? AND id != ?`, [nextSlug, id]);
      if (clash) throw new Error(`MCP profile "${nextSlug}" already exists`);
    }
  }

  const nextName = data.name !== undefined ? String(data.name).trim() : existing.name;
  if (!nextName) throw new Error("Profile name is required");

  const nextDesc = data.description !== undefined ? String(data.description || "").trim() : existing.description;
  const nextRules = data.serverRules !== undefined
    ? normalizeServerRules(data.serverRules)
    : normalizeServerRules(parseJson(existing.serverRules, []));

  assertCodeModeShape(data.codeMode);
  const nextCodeMode = data.codeMode !== undefined
    ? normalizeCodeModeConfig(data.codeMode)
    : normalizeCodeModeConfig(parseJson(existing.codeMode, {}));
  const nextScopePolicy = data.scopePolicy !== undefined
    ? normalizeScopePolicy(data.scopePolicy, { strict: true })
    : normalizeScopePolicy(parseJson(existing.scopePolicy, {}));

  db.run(
    `UPDATE ${TABLE} SET slug = ?, name = ?, description = ?, serverRules = ?, codeMode = ?, scopePolicy = ?, updatedAt = ? WHERE id = ?`,
    [nextSlug, nextName, nextDesc, stringifyJson(nextRules), stringifyJson(nextCodeMode), stringifyJson(nextScopePolicy), now(), id]
  );
  return getMcpProfileById(id);
}

export async function deleteMcpProfile(id) {
  const db = await getAdapter();
  const existing = db.get(`SELECT isDefault FROM ${TABLE} WHERE id = ?`, [id]);
  if (!existing) return false;
  if (existing.isDefault) throw new Error("Cannot delete the default MCP profile");
  const res = db.run(`DELETE FROM ${TABLE} WHERE id = ?`, [id]);
  return (res?.changes ?? 0) > 0;
}

export async function removeServerFromAllProfiles(serverId) {
  const db = await getAdapter();
  const rows = db.all(`SELECT id, serverRules FROM ${TABLE}`);
  for (const r of rows) {
    const rules = parseJson(r.serverRules, []);
    const filtered = rules.filter((item) => item.serverId !== serverId);
    if (filtered.length !== rules.length) {
      db.run(`UPDATE ${TABLE} SET serverRules = ?, updatedAt = ? WHERE id = ?`, [stringifyJson(filtered), now(), r.id]);
    }
  }
}
