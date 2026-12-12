// SQLite repository for Skills Hub context-budget profiles.
import { v4 as uuidv4 } from "uuid";
import { getAdapter } from "../driver.js";
import { parseJson, stringifyJson } from "../helpers/jsonCol.js";
import { validateSkillSlug } from "./skillsHubRepo.js";

const TABLE = "skillProfiles";
const now = () => new Date().toISOString();

export function normalizeSkillRules(rules) {
  if (!Array.isArray(rules)) return [];
  const seen = new Set();
  const out = [];
  for (const r of rules) {
    if (!r || typeof r !== "object" || typeof r.skillId !== "string" || !r.skillId.trim()) continue;
    const skillId = r.skillId.trim();
    if (seen.has(skillId)) continue;
    seen.add(skillId);
    out.push({
      skillId,
      enabled: r.enabled !== false,
    });
  }
  return out;
}

function rowToProfile(row) {
  if (!row) return null;
  return {
    id: row.id,
    slug: row.slug,
    name: row.name,
    description: row.description || "",
    skillRules: normalizeSkillRules(parseJson(row.skillRules, [])),
    isDefault: Boolean(row.isDefault),
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

export async function ensureDefaultSkillProfile() {
  const db = await getAdapter();
  const existing = db.get(`SELECT * FROM ${TABLE} WHERE slug = 'default' OR isDefault = 1 ORDER BY isDefault DESC LIMIT 1`);
  if (existing) return rowToProfile(existing);

  const id = uuidv4();
  const ts = now();
  db.run(
    `INSERT INTO ${TABLE}(id, slug, name, description, skillRules, isDefault, createdAt, updatedAt)
     VALUES(?, 'default', 'Default (All Enabled)', 'Exposes all enabled skills unless overridden.', '[]', 1, ?, ?)`,
    [id, ts, ts]
  );
  return rowToProfile(db.get(`SELECT * FROM ${TABLE} WHERE id = ?`, [id]));
}

export async function listSkillProfiles() {
  await ensureDefaultSkillProfile();
  const db = await getAdapter();
  const rows = db.all(`SELECT * FROM ${TABLE} ORDER BY isDefault DESC, createdAt ASC`);
  return rows.map(rowToProfile);
}

export async function getSkillProfileById(id) {
  if (!id) return null;
  const db = await getAdapter();
  return rowToProfile(db.get(`SELECT * FROM ${TABLE} WHERE id = ?`, [id]));
}

export async function getSkillProfileBySlug(slug) {
  if (!slug || slug === "default") {
    return ensureDefaultSkillProfile();
  }
  const db = await getAdapter();
  return rowToProfile(db.get(`SELECT * FROM ${TABLE} WHERE slug = ?`, [String(slug).trim().toLowerCase()]));
}

export async function createSkillProfile(data) {
  await ensureDefaultSkillProfile();
  const db = await getAdapter();
  const slug = String(data?.slug || "").trim().toLowerCase();
  validateSkillSlug(slug);
  if (slug === "default") {
    throw new Error('Skill profile "default" already exists');
  }

  const existing = db.get(`SELECT id FROM ${TABLE} WHERE slug = ?`, [slug]);
  if (existing) throw new Error(`Skill profile "${slug}" already exists`);

  const name = String(data?.name || slug).trim();
  if (!name) throw new Error("Profile name is required");

  const id = uuidv4();
  const ts = now();
  const rules = normalizeSkillRules(data?.skillRules);
  db.run(
    `INSERT INTO ${TABLE}(id, slug, name, description, skillRules, isDefault, createdAt, updatedAt)
     VALUES(?, ?, ?, ?, ?, 0, ?, ?)`,
    [id, slug, name, String(data?.description || "").trim(), stringifyJson(rules), ts, ts]
  );
  return getSkillProfileById(id);
}

export async function updateSkillProfile(id, data) {
  const db = await getAdapter();
  const existing = db.get(`SELECT * FROM ${TABLE} WHERE id = ?`, [id]);
  if (!existing) return null;

  let nextSlug = existing.slug;
  if (data?.slug !== undefined && !existing.isDefault) {
    nextSlug = String(data.slug).trim().toLowerCase();
    validateSkillSlug(nextSlug);
    if (nextSlug !== existing.slug) {
      const clash = db.get(`SELECT id FROM ${TABLE} WHERE slug = ? AND id != ?`, [nextSlug, id]);
      if (clash) throw new Error(`Skill profile "${nextSlug}" already exists`);
    }
  }

  const nextName = data?.name !== undefined ? String(data.name).trim() : existing.name;
  if (!nextName) throw new Error("Profile name is required");

  const nextDesc = data?.description !== undefined ? String(data.description || "").trim() : existing.description;
  const nextRules = data?.skillRules !== undefined
    ? normalizeSkillRules(data.skillRules)
    : normalizeSkillRules(parseJson(existing.skillRules, []));

  db.run(
    `UPDATE ${TABLE} SET slug = ?, name = ?, description = ?, skillRules = ?, updatedAt = ? WHERE id = ?`,
    [nextSlug, nextName, nextDesc, stringifyJson(nextRules), now(), id]
  );
  return getSkillProfileById(id);
}

export async function deleteSkillProfile(id) {
  const db = await getAdapter();
  const existing = db.get(`SELECT isDefault FROM ${TABLE} WHERE id = ?`, [id]);
  if (!existing) return false;
  if (existing.isDefault) throw new Error("Cannot delete default skill profile");
  const res = db.run(`DELETE FROM ${TABLE} WHERE id = ?`, [id]);
  return (res?.changes ?? 0) > 0;
}

export async function removeSkillFromAllProfiles(skillId) {
  if (!skillId) return;
  const db = await getAdapter();
  const rows = db.all(`SELECT id, skillRules FROM ${TABLE}`);
  for (const r of rows) {
    const rules = parseJson(r.skillRules, []);
    const filtered = rules.filter((item) => item.skillId !== skillId);
    if (filtered.length !== rules.length) {
      db.run(`UPDATE ${TABLE} SET skillRules = ?, updatedAt = ? WHERE id = ?`, [stringifyJson(filtered), now(), r.id]);
    }
  }
}

/**
 * Move every profile reference from `dropId` to `keepId` (merge duplicate).
 * Enabled state per profile is the OR of the two entries: a skill stays on if
 * either copy was on in that profile. Idempotent: a profile that already lists
 * keepId only gets its enabled flag OR-ed, never duplicated.
 * The whole update runs in one transaction so a failure leaves profiles intact.
 */
export async function reassignSkillInProfiles(dropId, keepId) {
  if (!dropId || !keepId || dropId === keepId) return { updated: 0 };
  const db = await getAdapter();
  const rows = db.all(`SELECT id, skillRules FROM ${TABLE}`);
  let updated = 0;

  const apply = () => {
    for (const r of rows) {
      const rules = normalizeSkillRules(parseJson(r.skillRules, []));
      const drop = rules.find((x) => x.skillId === dropId);
      if (!drop) continue;
      const keep = rules.find((x) => x.skillId === keepId);
      const next = rules.filter((x) => x.skillId !== dropId);
      if (keep) {
        keep.enabled = Boolean(keep.enabled || drop.enabled);
      } else {
        next.push({ skillId: keepId, enabled: drop.enabled !== false });
      }
      db.run(`UPDATE ${TABLE} SET skillRules = ?, updatedAt = ? WHERE id = ?`, [
        stringifyJson(normalizeSkillRules(next)),
        now(),
        r.id,
      ]);
      updated++;
    }
  };

  if (typeof db.transaction === "function") db.transaction(apply);
  else apply();
  return { updated };
}

/**
 * Resolve enabled skills belonging to a profile.
 * Default profile: all enabled skills except explicit { enabled: false } overrides.
 * Custom profile: allowlist of enabled skills explicitly marked { enabled: true }.
 */
export function resolveProfileSkills(profile, allSkills = []) {
  const enabledSkills = (allSkills || []).filter((s) => s && s.enabled !== false);
  const rules = Array.isArray(profile?.skillRules) ? profile.skillRules : [];
  const ruleMap = new Map(rules.map((r) => [r.skillId, r]));

  if (!profile || profile.isDefault) {
    return enabledSkills.filter((s) => {
      const rule = ruleMap.get(s.id);
      return !rule || rule.enabled !== false;
    });
  }

  return enabledSkills.filter((s) => {
    const rule = ruleMap.get(s.id);
    return Boolean(rule && rule.enabled);
  });
}
