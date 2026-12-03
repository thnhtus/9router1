// SQLite repository for Skills Hub canonical skill metadata.
import { v4 as uuidv4 } from "uuid";
import { getAdapter } from "../driver.js";
import { parseJson, stringifyJson } from "../helpers/jsonCol.js";

const TABLE = "skillsHub";
const VALID_SOURCE_TYPES = new Set(["local", "github", "url", "builtin", "ai"]);
export const SKILL_SLUG_RE = /^[a-z0-9][a-z0-9-_]{0,63}$/;

const now = () => new Date().toISOString();

export function normalizeSkillSlug(raw) {
  return String(raw || "")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9-_]+/g, "-")
    .replace(/-{2,}/g, "-")
    .replace(/^[-_]+|[-_]+$/g, "")
    .slice(0, 64);
}

export function validateSkillSlug(slug) {
  if (
    !slug ||
    typeof slug !== "string" ||
    slug === "." ||
    slug === ".." ||
    slug.includes("/") ||
    slug.includes("\\") ||
    !SKILL_SLUG_RE.test(slug)
  ) {
    throw new Error("Skill slug must match ^[a-z0-9][a-z0-9-_]{0,63}$ (lowercase letters, digits, hyphens, underscores)");
  }
}

function normalizeSourceType(val) {
  return VALID_SOURCE_TYPES.has(val) ? val : "local";
}

function normalizeStringArray(arr) {
  if (!Array.isArray(arr)) return [];
  return [...new Set(arr.filter((x) => typeof x === "string" && x.trim()).map((x) => x.trim()))];
}

function clampRating(val) {
  if (val === undefined || val === null || val === "") return null;
  const n = Number(val);
  if (!Number.isFinite(n)) return null;
  return Math.max(0, Math.min(100, Math.round(n)));
}

function rowToSkill(row) {
  if (!row) return null;
  return {
    id: row.id,
    slug: row.slug,
    name: row.name,
    description: row.description || "",
    category: row.category || "Other",
    sourceType: row.sourceType || "local",
    sourceRef: row.sourceRef || null,
    enabled: Boolean(row.enabled),
    tags: parseJson(row.tags, []),
    autoScore: Number(row.autoScore) || 0,
    autoGrade: row.autoGrade || "C",
    userRating: row.userRating === null || row.userRating === undefined ? null : Number(row.userRating),
    signals: parseJson(row.signals, []),
    resources: parseJson(row.resources, []),
    contentHash: row.contentHash || null,
    charCount: Number(row.charCount) || 0,
    installedAt: row.installedAt,
    updatedAt: row.updatedAt,
  };
}

export async function listHubSkills({ enabledOnly = false } = {}) {
  const db = await getAdapter();
  const rows = enabledOnly
    ? db.all(`SELECT * FROM ${TABLE} WHERE enabled = 1 ORDER BY name COLLATE NOCASE ASC, slug ASC`)
    : db.all(`SELECT * FROM ${TABLE} ORDER BY name COLLATE NOCASE ASC, slug ASC`);
  return rows.map(rowToSkill);
}

export async function getHubSkillById(id) {
  if (!id) return null;
  const db = await getAdapter();
  return rowToSkill(db.get(`SELECT * FROM ${TABLE} WHERE id = ?`, [id]));
}

export async function getHubSkillBySlug(slug) {
  if (!slug) return null;
  const db = await getAdapter();
  return rowToSkill(db.get(`SELECT * FROM ${TABLE} WHERE slug = ?`, [String(slug).trim().toLowerCase()]));
}

/**
 * Create or update a skill metadata record keyed by slug.
 * Preserves existing `enabled` and `userRating` unless explicitly provided.
 */
export async function upsertHubSkill(data) {
  const slug = String(data?.slug || "").trim().toLowerCase();
  validateSkillSlug(slug);

  const db = await getAdapter();
  const existing = db.get(`SELECT * FROM ${TABLE} WHERE slug = ?`, [slug]);
  const ts = now();

  const name = String(data.name || existing?.name || slug).trim() || slug;
  const description = data.description !== undefined
    ? String(data.description || "").trim()
    : (existing?.description || "");
  const category = data.category !== undefined
    ? String(data.category || "Other").trim() || "Other"
    : (existing?.category || "Other");
  const sourceType = data.sourceType !== undefined
    ? normalizeSourceType(data.sourceType)
    : (existing?.sourceType || "local");
  const sourceRef = data.sourceRef !== undefined
    ? (data.sourceRef ? String(data.sourceRef) : null)
    : (existing?.sourceRef || null);
  const enabled = data.enabled !== undefined
    ? (data.enabled ? 1 : 0)
    : (existing ? existing.enabled : 1);
  const tags = data.tags !== undefined
    ? normalizeStringArray(data.tags)
    : parseJson(existing?.tags, []);
  const autoScore = data.autoScore !== undefined
    ? Math.max(0, Math.min(100, Math.round(Number(data.autoScore) || 0)))
    : (Number(existing?.autoScore) || 0);
  const autoGrade = data.autoGrade !== undefined
    ? String(data.autoGrade || "C")
    : (existing?.autoGrade || "C");
  const userRating = data.userRating !== undefined
    ? clampRating(data.userRating)
    : (existing?.userRating ?? null);
  const signals = data.signals !== undefined
    ? normalizeStringArray(data.signals)
    : parseJson(existing?.signals, []);
  const resources = data.resources !== undefined
    ? normalizeStringArray(data.resources)
    : parseJson(existing?.resources, []);
  const contentHash = data.contentHash !== undefined
    ? (data.contentHash || null)
    : (existing?.contentHash || null);
  const charCount = data.charCount !== undefined
    ? Math.max(0, Math.round(Number(data.charCount) || 0))
    : (Number(existing?.charCount) || 0);

  if (existing) {
    db.run(
      `UPDATE ${TABLE}
       SET name = ?, description = ?, category = ?, sourceType = ?, sourceRef = ?, enabled = ?,
           tags = ?, autoScore = ?, autoGrade = ?, userRating = ?, signals = ?, resources = ?,
           contentHash = ?, charCount = ?, updatedAt = ?
       WHERE id = ?`,
      [
        name,
        description,
        category,
        sourceType,
        sourceRef,
        enabled,
        stringifyJson(tags),
        autoScore,
        autoGrade,
        userRating,
        stringifyJson(signals),
        stringifyJson(resources),
        contentHash,
        charCount,
        ts,
        existing.id,
      ]
    );
    return getHubSkillById(existing.id);
  }

  const id = uuidv4();
  db.run(
    `INSERT INTO ${TABLE}(
      id, slug, name, description, category, sourceType, sourceRef, enabled,
      tags, autoScore, autoGrade, userRating, signals, resources, contentHash, charCount,
      installedAt, updatedAt
    ) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      id,
      slug,
      name,
      description,
      category,
      sourceType,
      sourceRef,
      enabled,
      stringifyJson(tags),
      autoScore,
      autoGrade,
      userRating,
      stringifyJson(signals),
      stringifyJson(resources),
      contentHash,
      charCount,
      ts,
      ts,
    ]
  );
  return getHubSkillById(id);
}

export async function updateHubSkill(id, patch = {}) {
  const db = await getAdapter();
  const existing = db.get(`SELECT * FROM ${TABLE} WHERE id = ?`, [id]);
  if (!existing) return null;

  const name = patch.name !== undefined ? (String(patch.name || "").trim() || existing.name) : existing.name;
  const description = patch.description !== undefined ? String(patch.description || "").trim() : existing.description;
  const category = patch.category !== undefined ? (String(patch.category || "Other").trim() || "Other") : existing.category;
  const enabled = patch.enabled !== undefined ? (patch.enabled ? 1 : 0) : existing.enabled;
  const tags = patch.tags !== undefined ? normalizeStringArray(patch.tags) : parseJson(existing.tags, []);
  const userRating = patch.userRating !== undefined ? clampRating(patch.userRating) : existing.userRating;
  const autoScore = patch.autoScore !== undefined ? Math.max(0, Math.min(100, Math.round(Number(patch.autoScore) || 0))) : existing.autoScore;
  const autoGrade = patch.autoGrade !== undefined ? String(patch.autoGrade || "C") : existing.autoGrade;
  const signals = patch.signals !== undefined ? normalizeStringArray(patch.signals) : parseJson(existing.signals, []);
  const resources = patch.resources !== undefined ? normalizeStringArray(patch.resources) : parseJson(existing.resources, []);
  const contentHash = patch.contentHash !== undefined ? (patch.contentHash || null) : existing.contentHash;
  const charCount = patch.charCount !== undefined ? Math.max(0, Math.round(Number(patch.charCount) || 0)) : existing.charCount;

  db.run(
    `UPDATE ${TABLE}
     SET name = ?, description = ?, category = ?, enabled = ?, tags = ?, userRating = ?,
         autoScore = ?, autoGrade = ?, signals = ?, resources = ?, contentHash = ?, charCount = ?, updatedAt = ?
     WHERE id = ?`,
    [
      name,
      description,
      category,
      enabled,
      stringifyJson(tags),
      userRating,
      autoScore,
      autoGrade,
      stringifyJson(signals),
      stringifyJson(resources),
      contentHash,
      charCount,
      now(),
      id,
    ]
  );
  return getHubSkillById(id);
}

export async function deleteHubSkill(id) {
  if (!id) return false;
  const db = await getAdapter();
  const res = db.run(`DELETE FROM ${TABLE} WHERE id = ?`, [id]);
  return (res?.changes ?? 0) > 0;
}
