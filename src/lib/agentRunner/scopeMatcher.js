// Pure-JS POSIX glob matcher for bounded delegation scope evaluation.
// Out-of-Scope patterns ALWAYS take precedence over In-Scope patterns.

export function normalizeRelPath(input) {
  if (typeof input !== "string") return "";
  let p = input.trim().replace(/\\/g, "/");
  p = p.replace(/^\.\//, "");
  p = p.replace(/\/{2,}/g, "/");
  p = p.replace(/\/+$/, "");
  return p;
}

export function hasTraversalSegment(relPath) {
  const norm = normalizeRelPath(relPath);
  if (!norm) return false;
  if (norm.startsWith("/")) return true;
  if (/^[A-Za-z]:\//.test(norm)) return true;
  return norm.split("/").some((seg) => seg === "..");
}

export function validatePatterns(patterns) {
  if (patterns === undefined || patterns === null) {
    return { ok: true, patterns: [] };
  }
  if (!Array.isArray(patterns)) {
    return { ok: false, patterns: [], error: "Scope patterns must be an array of strings" };
  }
  const out = [];
  for (const raw of patterns) {
    if (typeof raw !== "string") {
      return { ok: false, patterns: [], error: "Each scope pattern must be a string" };
    }
    const trimmed = raw.trim().replace(/\\/g, "/");
    if (!trimmed) continue;
    if (trimmed.length > 256) {
      return { ok: false, patterns: [], error: `Scope pattern exceeds 256 chars: "${trimmed.slice(0, 32)}..."` };
    }
    if (trimmed.startsWith("/") || /^[A-Za-z]:\//.test(trimmed)) {
      return { ok: false, patterns: [], error: `Scope pattern must be relative (no leading slash): "${trimmed}"` };
    }
    if (trimmed.split("/").some((seg) => seg === "..")) {
      return { ok: false, patterns: [], error: `Scope pattern must not contain ".." traversal: "${trimmed}"` };
    }
    const cleaned = trimmed.replace(/^\.\//, "").replace(/\/{2,}/g, "/");
    if (cleaned && !out.includes(cleaned)) out.push(cleaned);
  }
  return { ok: true, patterns: out };
}

function escapeRegexChar(ch) {
  return ch.replace(/[.+^${}()|[\]\\]/g, "\\$&");
}

export function globToRegExp(pattern) {
  let pat = String(pattern || "").trim().replace(/\\/g, "/").replace(/^\.\//, "").replace(/\/{2,}/g, "/");
  if (pat.endsWith("/")) pat = `${pat}**`;

  let regex = "^";
  let i = 0;
  while (i < pat.length) {
    if (pat[i] === "*" && pat[i + 1] === "*") {
      if (pat[i + 2] === "/") {
        regex += "(?:.*/)?";
        i += 3;
      } else {
        regex += ".*";
        i += 2;
      }
      continue;
    }
    if (pat[i] === "*") {
      regex += "[^/]*";
      i += 1;
      continue;
    }
    if (pat[i] === "?") {
      regex += "[^/]";
      i += 1;
      continue;
    }
    regex += escapeRegexChar(pat[i]);
    i += 1;
  }
  regex += "$";
  return new RegExp(regex);
}

export function matchesPattern(relPath, pattern) {
  const norm = normalizeRelPath(relPath);
  if (!norm || !pattern) return false;
  const pat = String(pattern).trim().replace(/\\/g, "/").replace(/^\.\//, "").replace(/\/{2,}/g, "/");
  if (!pat) return false;

  if (globToRegExp(pat).test(norm)) return true;
  // Directory prefix match: "src/auth" matches "src/auth/jwt.js"
  const cleanDir = pat.replace(/\/+$/, "");
  if (!cleanDir.includes("*") && !cleanDir.includes("?") && norm.startsWith(`${cleanDir}/`)) {
    return true;
  }
  return false;
}

export function matchesAny(relPath, patterns) {
  if (!Array.isArray(patterns) || patterns.length === 0) return false;
  return patterns.some((p) => matchesPattern(relPath, p));
}

/**
 * Classify a workspace-relative path against a contract's inScope and outOfScope patterns.
 * Out-of-Scope (Do-Not-Touch) ALWAYS takes precedence over In-Scope.
 */
export function classifyPath(relPath, { inScope = [], outOfScope = [] } = {}) {
  if (matchesAny(relPath, outOfScope)) return "forbidden";
  if (!Array.isArray(inScope) || inScope.length === 0) return "in-scope";
  if (matchesAny(relPath, inScope)) return "in-scope";
  return "out-of-scope";
}
