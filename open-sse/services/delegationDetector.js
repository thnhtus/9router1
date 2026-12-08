// Passive, strictly fail-open red-flag detector for proxied multi-turn tool sessions.
// Engine-only module (open-sse/): MUST NOT import anything from src/.
import crypto from "node:crypto";
import { ROLE } from "../translator/schema/roles.js";
import { CLAUDE_BLOCK, OPENAI_BLOCK, RESPONSES_ITEM } from "../translator/schema/blocks.js";

const DEFAULT_CONFIG = {
  enabled: true,
  loopThreshold: 3,
  maxDistinctFiles: 12,
  sensitivePathPatterns: ["**/auth/**", "**/payment*/**", "**/migrations/**", "**/.env*"],
};

const MUTATING_TOOLS = new Set([
  "edit",
  "write",
  "multiedit",
  "notebookedit",
  "apply_patch",
  "str_replace_editor",
  "write_file",
  "edit_file",
  "create_file",
  "delete_file",
]);

const DEDUP_TTL_MS = 5 * 60 * 1000;
const DEDUP_MAX = 500;
const SINK_KEY = "__9routerDelegationAlertSink";
const DEDUP_KEY = "__9routerDelegationDedupCache";

function getDedupCache() {
  if (!(globalThis[DEDUP_KEY] instanceof Map)) {
    globalThis[DEDUP_KEY] = new Map();
  }
  return globalThis[DEDUP_KEY];
}

export function installDelegationAlertSink(fn) {
  globalThis[SINK_KEY] = typeof fn === "function" ? fn : null;
}

export function getDelegationAlertSink() {
  return typeof globalThis[SINK_KEY] === "function" ? globalThis[SINK_KEY] : null;
}

function globToRegex(pattern) {
  let pat = String(pattern || "").trim().replace(/\\/g, "/").replace(/^\.\//, "").replace(/\/{2,}/g, "/");
  if (pat.endsWith("/")) pat = `${pat}**`;
  let re = "^";
  for (let i = 0; i < pat.length; i += 1) {
    if (pat[i] === "*" && pat[i + 1] === "*") {
      if (pat[i + 2] === "/") {
        re += "(?:.*/)?";
        i += 2;
      } else {
        re += ".*";
        i += 1;
      }
    } else if (pat[i] === "*") {
      re += "[^/]*";
    } else if (pat[i] === "?") {
      re += "[^/]";
    } else {
      re += pat[i].replace(/[.+^${}()|[\]\\]/g, "\\$&");
    }
  }
  re += "$";
  return new RegExp(re);
}

function matchesAnyPattern(filePath, patterns) {
  if (!filePath || !Array.isArray(patterns) || patterns.length === 0) return false;
  const norm = String(filePath).trim().replace(/\\/g, "/").replace(/^\.\//, "");
  return patterns.some((p) => {
    try {
      return globToRegex(p).test(norm);
    } catch {
      return false;
    }
  });
}

function safeJsonParse(raw) {
  if (typeof raw !== "string") return raw;
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

function extractTargetPath(args) {
  const obj = typeof args === "string" ? safeJsonParse(args) : args;
  if (!obj || typeof obj !== "object") return "";
  for (const k of ["file_path", "filepath", "path", "file", "target_file", "target"]) {
    if (typeof obj[k] === "string" && obj[k].trim()) {
      return obj[k].trim().replace(/\\/g, "/");
    }
  }
  return "";
}

function extractTextContent(content) {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content
      .map((item) => (item && typeof item.text === "string" ? item.text : ""))
      .filter(Boolean)
      .join("\n");
  }
  return "";
}

function looksLikeErrorText(text) {
  if (typeof text !== "string" || !text.trim()) return false;
  if (/^\s*(error|err|fatal|exception|traceback|exit code [1-9])/im.test(text)) return true;
  if (/"is_error"\s*:\s*true/i.test(text) || /"error"\s*:/i.test(text)) return true;
  return false;
}

function firstErrorLineHash(text) {
  const line = String(text || "").split(/\r?\n/).find((l) => l.trim()) || "";
  return crypto.createHash("sha1").update(line.trim().slice(0, 180)).digest("hex").slice(0, 10);
}

/**
 * Extract normalized tool calls & tool results from OpenAI, Claude, or Responses bodies.
 */
function extractTurnTrace(body) {
  const callById = new Map(); // callId -> { name, target }
  const mutatingFiles = [];
  const results = []; // chronological list of { toolName, target, isError, errorHash }

  if (Array.isArray(body?.messages)) {
    for (const msg of body.messages) {
      if (!msg || typeof msg !== "object") continue;

      // OpenAI assistant tool_calls
      if (msg.role === ROLE.ASSISTANT && Array.isArray(msg.tool_calls)) {
        for (const tc of msg.tool_calls) {
          if (!tc || (tc.type && tc.type !== OPENAI_BLOCK.FUNCTION && tc.type !== "function")) continue;
          const name = String(tc.function?.name || tc.name || "").trim();
          const target = extractTargetPath(tc.function?.arguments ?? tc.arguments);
          if (tc.id) callById.set(tc.id, { name, target });
          if (MUTATING_TOOLS.has(name.toLowerCase()) && target) mutatingFiles.push(target);
        }
      }

      // OpenAI role: "tool" result
      if (msg.role === ROLE.TOOL) {
        const meta = callById.get(msg.tool_call_id) || { name: String(msg.name || "tool"), target: "" };
        const text = extractTextContent(msg.content);
        const isErr = msg.is_error === true || looksLikeErrorText(text);
        results.push({
          toolName: meta.name || "tool",
          target: meta.target || "",
          isError: isErr,
          errorHash: isErr ? firstErrorLineHash(text) : "",
        });
      }

      // Claude content blocks (tool_use / tool_result)
      if (Array.isArray(msg.content)) {
        for (const block of msg.content) {
          if (!block || typeof block !== "object") continue;
          if (block.type === CLAUDE_BLOCK.TOOL_USE) {
            const name = String(block.name || "").trim();
            const target = extractTargetPath(block.input);
            if (block.id) callById.set(block.id, { name, target });
            if (MUTATING_TOOLS.has(name.toLowerCase()) && target) mutatingFiles.push(target);
          } else if (block.type === CLAUDE_BLOCK.TOOL_RESULT) {
            const meta = callById.get(block.tool_use_id) || { name: "tool", target: "" };
            const text = extractTextContent(block.content);
            const isErr = block.is_error === true || looksLikeErrorText(text);
            results.push({
              toolName: meta.name || "tool",
              target: meta.target || "",
              isError: isErr,
              errorHash: isErr ? firstErrorLineHash(text) : "",
            });
          }
        }
      }
    }
  }

  // OpenAI Responses API input[]
  if (Array.isArray(body?.input)) {
    for (const item of body.input) {
      if (!item || typeof item !== "object") continue;
      if (item.type === RESPONSES_ITEM.FUNCTION_CALL || item.type === RESPONSES_ITEM.CUSTOM_TOOL_CALL) {
        const name = String(item.name || "").trim();
        const target = extractTargetPath(item.arguments ?? item.input);
        if (item.call_id) callById.set(item.call_id, { name, target });
        if (MUTATING_TOOLS.has(name.toLowerCase()) && target) mutatingFiles.push(target);
      } else if (item.type === RESPONSES_ITEM.FUNCTION_CALL_OUTPUT || item.type === RESPONSES_ITEM.CUSTOM_TOOL_CALL_OUTPUT) {
        const meta = callById.get(item.call_id) || { name: "tool", target: "" };
        const text = extractTextContent(item.output);
        const isErr = item.is_error === true || looksLikeErrorText(text);
        results.push({
          toolName: meta.name || "tool",
          target: meta.target || "",
          isError: isErr,
          errorHash: isErr ? firstErrorLineHash(text) : "",
        });
      }
    }
  }

  return { mutatingFiles, results };
}

export function detectDelegationRedFlags(body, config = {}) {
  try {
    const cfg = { ...DEFAULT_CONFIG, ...(config && typeof config === "object" ? config : {}) };
    if (cfg.enabled === false || !body || typeof body !== "object") return [];

    const loopThreshold = Math.max(2, Number(cfg.loopThreshold) || DEFAULT_CONFIG.loopThreshold);
    const maxDistinctFiles = Math.max(2, Number(cfg.maxDistinctFiles) || DEFAULT_CONFIG.maxDistinctFiles);
    const sensitivePatterns = Array.isArray(cfg.sensitivePathPatterns)
      ? cfg.sensitivePathPatterns
      : DEFAULT_CONFIG.sensitivePathPatterns;

    const { mutatingFiles, results } = extractTurnTrace(body);
    const alerts = [];

    // 1. Trailing consecutive identical tool errors
    if (results.length >= loopThreshold) {
      const last = results[results.length - 1];
      if (last?.isError) {
        const sig = `${last.toolName}:${last.target}:${last.errorHash}`;
        let streak = 0;
        for (let i = results.length - 1; i >= 0; i -= 1) {
          const r = results[i];
          if (!r.isError) break;
          if (`${r.toolName}:${r.target}:${r.errorHash}` !== sig) break;
          streak += 1;
        }
        if (streak >= loopThreshold) {
          alerts.push({
            alertType: "error-loop",
            severity: streak >= loopThreshold + 2 ? "high" : "warning",
            signature: sig,
            consecutiveCount: streak,
            affectedTargets: last.target ? [last.target] : [],
            toolName: last.toolName,
            summary: `${streak} consecutive matching errors on ${last.toolName}${last.target ? ` (${last.target})` : ""}`,
          });
        }
      }
    }

    // 2. Scope drift (distinct modified files or sensitive paths)
    const distinctFiles = [...new Set(mutatingFiles)];
    const sensitiveHits = distinctFiles.filter((f) => matchesAnyPattern(f, sensitivePatterns));
    if (sensitiveHits.length > 0 || distinctFiles.length >= maxDistinctFiles) {
      const reasons = [];
      if (sensitiveHits.length > 0) reasons.push(`sensitive paths (${sensitiveHits.slice(0, 3).join(", ")})`);
      if (distinctFiles.length >= maxDistinctFiles) reasons.push(`${distinctFiles.length} distinct files modified`);
      const sig = crypto
        .createHash("sha1")
        .update([...sensitiveHits, String(distinctFiles.length >= maxDistinctFiles)].join("|"))
        .digest("hex")
        .slice(0, 12);

      alerts.push({
        alertType: "scope-drift",
        severity: sensitiveHits.length > 0 ? "high" : "warning",
        signature: `drift:${sig}`,
        consecutiveCount: distinctFiles.length || sensitiveHits.length,
        affectedTargets: (sensitiveHits.length > 0 ? sensitiveHits : distinctFiles).slice(0, 20),
        toolName: null,
        summary: `Scope drift detected: ${reasons.join(" & ")}`,
      });
    }

    return alerts;
  } catch {
    return [];
  }
}

export function clearDelegationDedupCache() {
  getDedupCache().clear();
}

export function emitDelegationRedFlags(context = {}, body, config = {}) {
  try {
    const alerts = detectDelegationRedFlags(body, config);
    const sink = getDelegationAlertSink();
    if (!alerts.length || !sink) return [];

    const rig = context?.rig || null;
    const seat = context?.seat || null;
    const sessionKey = rig || seat
      ? `rig:${rig || "-"}|seat:${seat || "-"}`
      : `key:${context?.apiKeyId || context?.model || "local"}`;

    const dedupCache = getDedupCache();
    const now = Date.now();
    const emitted = [];
    for (const alert of alerts) {
      const dedupKey = `${sessionKey}|${alert.alertType}|${alert.signature}`;
      const prev = dedupCache.get(dedupKey);
      if (prev && now - prev < DEDUP_TTL_MS) continue;

      if (dedupCache.size >= DEDUP_MAX) {
        dedupCache.delete(dedupCache.keys().next().value);
      }
      dedupCache.set(dedupKey, now);

      const record = { ...alert, sessionKey, rig, seat };
      emitted.push(record);
      Promise.resolve(sink(record, context, config)).catch(() => {});
    }
    return emitted;
  } catch {
    return [];
  }
}
