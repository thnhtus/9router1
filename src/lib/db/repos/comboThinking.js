// Pure helpers for per-member combo thinking config.
// Storage: combos.thinking is a JSON map { "<memberModelString>": <level|null> }.
// `null` / absent / "auto" mean "inherit request-level thinking".

const LEVEL_RE = /^[a-z][a-z0-9_-]*$/i;

/**
 * Parse/validate a stored (already JSON-parsed or raw JSON string) thinking map.
 * Returns a plain object { [model]: level | null } or null.
 * Invalid shape (array, non-object, empty object) => null.
 */
export function parseComboThinking(raw) {
  if (raw == null) return null;
  let value = raw;
  if (typeof value === "string") {
    try {
      value = JSON.parse(value);
    } catch {
      return null;
    }
  }
  if (value == null || typeof value !== "object" || Array.isArray(value)) return null;
  const out = {};
  for (const [key, val] of Object.entries(value)) {
    if (typeof key !== "string") continue;
    const model = key.trim();
    if (!model) continue;
    if (val === null) {
      out[model] = null;
      continue;
    }
    if (typeof val !== "string") continue; // reject nested objects/arrays/numbers
    const level = val.trim().toLowerCase();
    if (!level) continue;
    if (level === "auto" || LEVEL_RE.test(level)) out[model] = level;
  }
  return Object.keys(out).length ? out : null;
}

/**
 * Resolve the per-member thinking level map for a combo's active member models.
 * Filters the stored `thinking` map to `models` and collapses "auto"/absent to null.
 * @param {string[]} models active combo member model strings
 * @param {object|null} thinking stored thinking map (from parseComboThinking)
 * @returns {Record<string, string|null>}
 */
export function thinkingMapForModel(models, thinking) {
  const out = {};
  if (!Array.isArray(models) || !models.length) return out;
  const map = parseComboThinking(thinking) || {};
  for (const m of models) {
    if (typeof m !== "string" || !m.trim()) continue;
    const raw = map[m] ?? map[m.trim()];
    const level = typeof raw === "string" ? raw.trim().toLowerCase() : null;
    out[m] = level && level !== "auto" ? level : null;
  }
  return out;
}

export const __test__ = { LEVEL_RE };
