// Opt-in Tool Scope Policy validator & evaluator for MCP Profiles.
import { matchesAny, normalizeRelPath, validatePatterns } from "../agentRunner/scopeMatcher.js";

export const SCOPE_POLICY_MODES = ["unrestricted", "read-only", "bounded"];

export const DEFAULT_SCOPE_POLICY = {
  enabled: false,
  mode: "unrestricted",
  deniedPathPatterns: [],
  allowedToolNames: [],
};

const MUTATING_TOOL_RE = /(write|edit|delete|remove|create|update|patch|exec|run|bash|shell|commit|push|drop|migrate|mkdir|rm|mv|cp|put|post|insert)/i;
const PATH_ARG_KEYS = new Set([
  "path", "file_path", "filepath", "file", "target", "target_file", "cwd",
  "dir", "directory", "files", "paths", "destination", "dest", "src", "source",
]);
const COMMAND_ARG_KEYS = new Set(["command", "cmd", "script"]);

export function normalizeScopePolicy(input, { strict = false } = {}) {
  if (input === undefined || input === null) {
    return { ...DEFAULT_SCOPE_POLICY };
  }
  if (typeof input !== "object" || Array.isArray(input)) {
    if (strict) throw new Error("Invalid scopePolicy: must be an object");
    return { ...DEFAULT_SCOPE_POLICY };
  }

  const mode = input.mode ? String(input.mode).trim() : "unrestricted";
  if (!SCOPE_POLICY_MODES.includes(mode)) {
    if (strict) throw new Error(`Invalid scopePolicy mode "${mode}". Allowed: ${SCOPE_POLICY_MODES.join(", ")}`);
  }

  const patRes = validatePatterns(input.deniedPathPatterns);
  if (!patRes.ok) {
    if (strict) throw new Error(`Invalid scopePolicy deniedPathPatterns: ${patRes.error}`);
  }

  const allowedToolNames = Array.isArray(input.allowedToolNames)
    ? [...new Set(input.allowedToolNames.map((n) => String(n || "").trim()).filter(Boolean))]
    : [];

  return {
    enabled: Boolean(input.enabled),
    mode: SCOPE_POLICY_MODES.includes(mode) ? mode : "unrestricted",
    deniedPathPatterns: patRes.ok ? patRes.patterns : [],
    allowedToolNames,
  };
}

function collectCandidatePaths(val, keyHint = "", out = [], depth = 0) {
  if (depth > 6 || val === null || val === undefined) return out;
  if (typeof val === "string") {
    const trimmed = val.trim();
    if (!trimmed) return out;
    if (PATH_ARG_KEYS.has(keyHint.toLowerCase())) {
      out.push(normalizeRelPath(trimmed));
    } else if (COMMAND_ARG_KEYS.has(keyHint.toLowerCase())) {
      const tokens = trimmed.split(/\s+/);
      for (const tok of tokens) {
        if (tok.includes("/") || tok.includes("\\") || tok.includes(".env")) {
          out.push(normalizeRelPath(tok.replace(/^['"]|['"]$/g, "")));
        }
      }
    }
    return out;
  }
  if (Array.isArray(val)) {
    for (const item of val) collectCandidatePaths(item, keyHint, out, depth + 1);
    return out;
  }
  if (typeof val === "object") {
    for (const [k, v] of Object.entries(val)) {
      collectCandidatePaths(v, k, out, depth + 1);
    }
  }
  return out;
}

/**
 * Evaluate a single MCP tool invocation against a profile's opt-in scopePolicy.
 * Returns { allowed: true } or { allowed: false, reason, matchedRule, matchedPath }.
 */
export function evaluateToolScopePolicy(policy, toolName, args = {}) {
  if (!policy || !policy.enabled || policy.mode === "unrestricted") {
    return { allowed: true };
  }

  const name = String(toolName || "").trim();
  const allowedOverride = Array.isArray(policy.allowedToolNames) && policy.allowedToolNames.includes(name);

  if (policy.mode === "read-only" && MUTATING_TOOL_RE.test(name) && !allowedOverride) {
    return {
      allowed: false,
      reason: `mode is "read-only" and tool "${name}" is not in allowedToolNames`,
      matchedRule: "read-only",
      matchedPath: null,
    };
  }

  const denied = Array.isArray(policy.deniedPathPatterns) ? policy.deniedPathPatterns : [];
  if (denied.length > 0 && !allowedOverride) {
    const candidates = collectCandidatePaths(args);
    for (const p of candidates) {
      if (matchesAny(p, denied)) {
        return {
          allowed: false,
          reason: `path "${p}" matches deniedPathPatterns`,
          matchedRule: "deniedPathPatterns",
          matchedPath: p,
        };
      }
    }
  }

  return { allowed: true };
}
