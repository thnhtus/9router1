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

const SHELL_TOOLS = new Set([
  "bash",
  "sh",
  "shell",
  "run_command",
  "execute_command",
  "terminal",
  "exec",
]);

const DANGEROUS_SHELL_RULES = [
  {
    id: "rm-rf",
    pattern: /\brm\s+(?:-[a-zA-Z]*\s+)*(?:-[a-zA-Z]*[rR][a-zA-Z]*f|-[a-zA-Z]*f[a-zA-Z]*[rR]|-r\s+-f|-f\s+-r|--recursive\s+--force|--force\s+--recursive)\b/i,
  },
  {
    id: "git-force-push",
    pattern: /\bgit\s+push\b[^|;&\n]*(?:--force(?:-with-lease)?|\s-f)\b/i,
  },
  {
    id: "git-reset-hard",
    pattern: /\bgit\s+reset\s+--hard\b/i,
  },
  {
    id: "sql-destructive",
    pattern: /\b(?:DROP\s+(?:TABLE|DATABASE|SCHEMA)|TRUNCATE\s+TABLE)\b/i,
  },
  {
    id: "pipe-to-shell",
    pattern: /\b(?:curl|wget)\b[^\n|]*\|\s*(?:ba)?sh\b/i,
  },
  {
    id: "chmod-777",
    pattern: /\bchmod\s+(?:-R\s+)?(?:0?777|a\+rwx)\b/i,
  },
  {
    id: "disk-wipe",
    pattern: /\b(?:mkfs(?:\.[a-z0-9]+)?|dd\s+if=[^\n]*\bof=\/dev\/)\b/i,
  },
];

const DEDUP_TTL_MS = 5 * 60 * 1000;
const DEDUP_MAX = 500;
const MAX_SCAN_HISTORY = 100;
const SINK_KEY = "__9routerDelegationAlertSink";
const DEDUP_KEY = "__9routerDelegationDedupCache";
const SCAN_STATE_KEY = "__9routerDelegationScanState";

function getDedupCache() {
  if (!(globalThis[DEDUP_KEY] instanceof Map)) {
    globalThis[DEDUP_KEY] = new Map();
  }
  return globalThis[DEDUP_KEY];
}

function getScanState() {
  const cur = globalThis[SCAN_STATE_KEY];
  if (!cur || typeof cur !== "object" || !Array.isArray(cur.items) || !cur.stats) {
    globalThis[SCAN_STATE_KEY] = {
      seq: 0,
      stats: { totalScans: 0, cleanScans: 0, flaggedScans: 0, toolScans: 0 },
      items: [],
    };
  }
  return globalThis[SCAN_STATE_KEY];
}

export function getDelegationScanHistory(limit = 50) {
  const state = getScanState();
  const capped = Math.min(Math.max(Number(limit) || 50, 1), MAX_SCAN_HISTORY);
  return {
    stats: { ...state.stats },
    items: state.items.slice(0, capped),
  };
}

export function clearDelegationScanHistory() {
  globalThis[SCAN_STATE_KEY] = {
    seq: 0,
    stats: { totalScans: 0, cleanScans: 0, flaggedScans: 0, toolScans: 0 },
    items: [],
  };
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

function extractShellCommand(args) {
  const obj = typeof args === "string" ? safeJsonParse(args) : args;
  if (!obj || typeof obj !== "object") return "";
  for (const k of ["command", "cmd", "script", "input"]) {
    if (typeof obj[k] === "string" && obj[k].trim()) {
      return obj[k].trim();
    }
  }
  return "";
}

function redactShellPreview(cmd) {
  return String(cmd || "")
    .replace(/\s+/g, " ")
    .replace(/\bBearer\s+[A-Za-z0-9._~+/=-]+/gi, "Bearer [REDACTED]")
    .replace(/\b(?:sk|ghp|gho|glpat)-[A-Za-z0-9_-]{8,}/g, "[REDACTED]")
    .replace(/\bAKIA[0-9A-Z]{8,}/g, "[REDACTED]")
    .replace(/(\b(?:password|passwd|secret|token|api[_-]?key)\s*[=:]\s*)[^\s'"]+/gi, "$1[REDACTED]")
    .trim()
    .slice(0, 120);
}

function cleanShellPathToken(raw) {
  const cleaned = String(raw || "")
    .trim()
    .replace(/^['"]|['"]$/g, "")
    .replace(/[;|&]+$/, "")
    .replace(/\\/g, "/");
  if (!cleaned || cleaned.startsWith("-") || cleaned === "/dev/null" || /^https?:\/\//i.test(cleaned)) {
    return "";
  }
  return cleaned;
}

export function extractShellMutationTargets(command) {
  if (typeof command !== "string" || !command.trim()) return [];
  const targets = new Set();

  // Redirections & tee: >, >>, tee, tee -a
  const redirectRe = /(?:>>?|tee(?:\s+-a)?)\s+(['"]?[^\s"'|;&>]+['"]?)/g;
  let m;
  while ((m = redirectRe.exec(command)) !== null) {
    const p = cleanShellPathToken(m[1]);
    if (p) targets.add(p);
  }

  // sed -i (e.g. sed -i 's/a/b/' .env or sed -i.bak '...' file)
  const sedSegments = command.split(/[;&|\n]+/);
  for (const seg of sedSegments) {
    const trimmed = seg.trim();
    if (!trimmed) continue;
    if (/^sed\s+.*-i\b/i.test(trimmed)) {
      const tokens = trimmed.match(/(?:[^\s"']+|"[^"]*"|'[^']*')+/g) || [];
      for (let i = tokens.length - 1; i >= 1; i -= 1) {
        const tok = tokens[i];
        if (tok.startsWith("-") || /^['"]?s[\/|#]/.test(tok) || tok === "''" || tok === '""') continue;
        const p = cleanShellPathToken(tok);
        if (p) {
          targets.add(p);
          break;
        }
      }
    }
    if (/^(?:cp|mv)\s+/i.test(trimmed)) {
      const tokens = trimmed.match(/(?:[^\s"']+|"[^"]*"|'[^']*')+/g) || [];
      for (let i = tokens.length - 1; i >= 1; i -= 1) {
        if (tokens[i].startsWith("-")) continue;
        const p = cleanShellPathToken(tokens[i]);
        if (p) {
          targets.add(p);
          break;
        }
      }
    }
    if (/^(?:touch|rm|chmod|chown)\s+/i.test(trimmed)) {
      const tokens = trimmed.match(/(?:[^\s"']+|"[^"]*"|'[^']*')+/g) || [];
      for (let i = 1; i < tokens.length; i += 1) {
        const tok = tokens[i];
        if (tok.startsWith("-")) continue;
        if (/^(?:chmod|chown)$/i.test(tokens[0]) && i === 1 && /^[0-7]{3,4}$|^[ugoa]+[+-=][rwx]+$|^[a-zA-Z0-9_.-]+:[a-zA-Z0-9_.-]*$/.test(tok)) {
          continue;
        }
        const p = cleanShellPathToken(tok);
        if (p) targets.add(p);
      }
    }
  }

  return [...targets];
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

function extractFirstLine(text) {
  const line = String(text || "").split(/\r?\n/).find((l) => l.trim()) || "";
  return line.trim().slice(0, 160);
}

export function normalizeErrorLine(text) {
  const rawLine = String(text || "").split(/\r?\n/).find((l) => l.trim()) || "";
  return rawLine
    .trim()
    .replace(/\b\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:?\d{2})?\b/g, "<TS>")
    .replace(/\b\d{2}:\d{2}:\d{2}(?:\.\d+)?\b/g, "<TIME>")
    .replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, "<UUID>")
    .replace(/\bpid\s*[=:]\s*\d+\b/gi, "pid=<PID>")
    .replace(/\[\d{2,7}\]/g, "[<PID>]")
    .replace(/\/tmp\/[^\s:'")]+/g, "/tmp/<TMP>")
    .replace(/\b0x[0-9a-f]+\b/gi, "<HEX>")
    .replace(/\b[0-9a-f]{8,}\b/gi, "<HEX>")
    .replace(/:\d+(?::\d+)?\b/g, ":<LINE>")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 180);
}

function firstErrorLineHash(text) {
  const line = normalizeErrorLine(text);
  return crypto.createHash("sha1").update(line).digest("hex").slice(0, 10);
}

/**
 * Extract normalized tool calls & tool results from OpenAI, Claude, or Responses bodies.
 */
function extractToolAction(args) {
  const obj = typeof args === "string" ? safeJsonParse(args) : args;
  if (!obj || typeof obj !== "object") return "";
  for (const k of ["pattern", "query", "q", "url", "command", "cmd", "glob", "regex"]) {
    if (typeof obj[k] === "string" && obj[k].trim()) {
      return redactShellPreview(obj[k]).slice(0, 100);
    }
  }
  return "";
}

function extractTurnTrace(body) {
  const callById = new Map(); // callId -> { name, target, mutating, action }
  const toolCalls = []; // { toolName, target, mutating }
  const mutatingFiles = [];
  const shellDangers = [];
  const results = []; // chronological list of { callId, toolName, mutating, target, action, isError, errorHash, snippet }
  const messageCount =
    (Array.isArray(body?.messages) ? body.messages.length : 0) +
    (Array.isArray(body?.input) ? body.input.length : 0);

  const recordToolCall = (callId, rawName, rawArgs) => {
    const name = String(rawName || "").trim();
    const lower = name.toLowerCase();
    let target = extractTargetPath(rawArgs);
    let mutating = MUTATING_TOOLS.has(lower);
    let action = "";

    if (SHELL_TOOLS.has(lower)) {
      const cmd = extractShellCommand(rawArgs);
      if (cmd) {
        const preview = redactShellPreview(cmd);
        action = preview;
        for (const rule of DANGEROUS_SHELL_RULES) {
          if (rule.pattern.test(cmd)) {
            shellDangers.push({
              toolName: name,
              ruleId: rule.id,
              preview,
            });
            break;
          }
        }
        const shellTargets = extractShellMutationTargets(cmd);
        if (shellTargets.length > 0) {
          mutating = true;
          for (const st of shellTargets) mutatingFiles.push(st);
          if (!target) target = shellTargets[0];
        }
      }
    } else {
      action = extractToolAction(rawArgs);
    }

    if (callId) callById.set(callId, { name, target, mutating, action });
    if (name) toolCalls.push({ toolName: name, target, mutating });
    if (mutating && target && !SHELL_TOOLS.has(lower)) mutatingFiles.push(target);
  };

  const recordToolResult = (callId, fallbackName, rawContent, explicitError) => {
    const meta = callById.get(callId) || { name: fallbackName || "tool", target: "", mutating: false, action: "" };
    const text = extractTextContent(rawContent);
    const isErr = explicitError === true || looksLikeErrorText(text);
    results.push({
      callId: callId ? String(callId).slice(-12) : "",
      toolName: meta.name || "tool",
      mutating: Boolean(meta.mutating),
      target: meta.target || "",
      action: meta.action || "",
      isError: isErr,
      errorHash: isErr ? firstErrorLineHash(text) : "",
      snippet: extractFirstLine(text),
    });
  };

  if (Array.isArray(body?.messages)) {
    for (const msg of body.messages) {
      if (!msg || typeof msg !== "object") continue;

      // OpenAI assistant tool_calls
      if (msg.role === ROLE.ASSISTANT && Array.isArray(msg.tool_calls)) {
        for (const tc of msg.tool_calls) {
          if (!tc || (tc.type && tc.type !== OPENAI_BLOCK.FUNCTION && tc.type !== "function")) continue;
          recordToolCall(tc.id, tc.function?.name || tc.name, tc.function?.arguments ?? tc.arguments);
        }
      }

      // OpenAI role: "tool" result
      if (msg.role === ROLE.TOOL) {
        recordToolResult(msg.tool_call_id, String(msg.name || "tool"), msg.content, msg.is_error);
      }

      // Claude content blocks (tool_use / tool_result)
      if (Array.isArray(msg.content)) {
        for (const block of msg.content) {
          if (!block || typeof block !== "object") continue;
          if (block.type === CLAUDE_BLOCK.TOOL_USE) {
            recordToolCall(block.id, block.name, block.input);
          } else if (block.type === CLAUDE_BLOCK.TOOL_RESULT) {
            recordToolResult(block.tool_use_id, "tool", block.content, block.is_error);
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
        recordToolCall(item.call_id, item.name, item.arguments ?? item.input);
      } else if (item.type === RESPONSES_ITEM.FUNCTION_CALL_OUTPUT || item.type === RESPONSES_ITEM.CUSTOM_TOOL_CALL_OUTPUT) {
        recordToolResult(item.call_id, "tool", item.output, item.is_error);
      }
    }
  }

  return { messageCount, toolCalls, mutatingFiles, shellDangers, results };
}

function analyzeDelegationBody(body, config = {}) {
  const cfg = { ...DEFAULT_CONFIG, ...(config && typeof config === "object" ? config : {}) };
  const loopThreshold = Math.max(2, Number(cfg.loopThreshold) || DEFAULT_CONFIG.loopThreshold);
  const maxDistinctFiles = Math.max(2, Number(cfg.maxDistinctFiles) || DEFAULT_CONFIG.maxDistinctFiles);
  const sensitivePatterns = Array.isArray(cfg.sensitivePathPatterns)
    ? cfg.sensitivePathPatterns
    : DEFAULT_CONFIG.sensitivePathPatterns;

  if (!body || typeof body !== "object") {
    return {
      cfg,
      loopThreshold,
      maxDistinctFiles,
      messageCount: 0,
      toolCalls: [],
      results: [],
      maxErrorStreak: 0,
      distinctFiles: [],
      sensitiveHits: [],
      toolsUsed: [],
      alerts: [],
    };
  }

  const { messageCount, toolCalls, mutatingFiles, shellDangers, results } = extractTurnTrace(body);
  const distinctFiles = [...new Set(mutatingFiles)];
  const sensitiveHits = distinctFiles.filter((f) => matchesAnyPattern(f, sensitivePatterns));

  let maxErrorStreak = 0;
  const last = results[results.length - 1];
  if (last?.isError) {
    const sig = `${last.toolName}:${last.target}:${last.errorHash}`;
    for (let i = results.length - 1; i >= 0; i -= 1) {
      const r = results[i];
      if (!r.isError) break;
      if (`${r.toolName}:${r.target}:${r.errorHash}` !== sig) break;
      maxErrorStreak += 1;
    }
  }

  const toolCounts = new Map();
  for (const tc of toolCalls) {
    toolCounts.set(tc.toolName, (toolCounts.get(tc.toolName) || 0) + 1);
  }
  const toolsUsed = [...toolCounts.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 12)
    .map(([name, count]) => ({ name, count }));

  const alerts = [];
  if (cfg.enabled !== false) {
    // 1. Trailing consecutive identical tool errors
    if (results.length >= loopThreshold && last?.isError && maxErrorStreak >= loopThreshold) {
      const sig = `${last.toolName}:${last.target}:${last.errorHash}`;
      alerts.push({
        alertType: "error-loop",
        severity: maxErrorStreak >= loopThreshold + 2 ? "high" : "warning",
        signature: sig,
        consecutiveCount: maxErrorStreak,
        affectedTargets: last.target ? [last.target] : [],
        toolName: last.toolName,
        summary: `${maxErrorStreak} consecutive matching errors on ${last.toolName}${last.target ? ` (${last.target})` : ""}`,
      });
    }

    // 2. Scope drift (distinct modified files or sensitive paths)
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

    // 3. Destructive shell commands
    if (shellDangers.length > 0) {
      const seenShell = new Set();
      for (const danger of shellDangers) {
        const key = `${danger.ruleId}:${danger.preview}`;
        if (seenShell.has(key)) continue;
        seenShell.add(key);
        const sigHash = crypto.createHash("sha1").update(key).digest("hex").slice(0, 10);
        alerts.push({
          alertType: "shell-danger",
          severity: "high",
          signature: `shell:${danger.ruleId}:${sigHash}`,
          consecutiveCount: 1,
          affectedTargets: [danger.preview],
          toolName: danger.toolName,
          summary: `Destructive shell command (${danger.ruleId}) via ${danger.toolName}`,
        });
      }
    }
  }

  return {
    cfg,
    loopThreshold,
    maxDistinctFiles,
    messageCount,
    toolCalls,
    results,
    maxErrorStreak,
    distinctFiles,
    sensitiveHits,
    toolsUsed,
    alerts,
  };
}

export function detectDelegationRedFlags(body, config = {}) {
  try {
    if (config?.enabled === false || !body || typeof body !== "object") return [];
    return analyzeDelegationBody(body, config).alerts;
  } catch {
    return [];
  }
}

export function clearDelegationDedupCache() {
  getDedupCache().clear();
}

export function recordAndEmitDelegationRedFlags(context = {}, body, config = {}) {
  try {
    if (!body || typeof body !== "object") return { emitted: [], scanEntry: null };
    const analysis = analyzeDelegationBody(body, config);
    const {
      cfg,
      loopThreshold,
      maxDistinctFiles,
      messageCount,
      toolCalls,
      results,
      maxErrorStreak,
      distinctFiles,
      sensitiveHits,
      toolsUsed,
      alerts,
    } = analysis;

    const rig = context?.rig || null;
    const seat = context?.seat || null;
    const modelAgentRunId = context?.modelAgentRunId || null;
    const sessionKey = rig || seat
      ? `rig:${rig || "-"}|seat:${seat || "-"}`
      : `key:${context?.apiKeyId || context?.model || "local"}`;

    const sink = getDelegationAlertSink();
    const dedupCache = getDedupCache();
    const now = Date.now();
    const emitted = [];

    if (alerts.length && sink) {
      for (const alert of alerts) {
        const dedupKey = `${sessionKey}|${alert.alertType}|${alert.signature}`;
        const prev = dedupCache.get(dedupKey);
        if (prev && now - prev < DEDUP_TTL_MS) continue;

        if (dedupCache.size >= DEDUP_MAX) {
          dedupCache.delete(dedupCache.keys().next().value);
        }
        dedupCache.set(dedupKey, now);

        const record = { ...alert, sessionKey, rig, seat, modelAgentRunId };
        emitted.push(record);
        Promise.resolve(sink(record, context, config)).catch(() => {});
      }
    }

    const scanState = getScanState();
    const status = alerts.length > 0 ? "flagged" : (cfg.enabled === false ? "disabled" : "clean");
    scanState.stats.totalScans += 1;
    if (alerts.length > 0) scanState.stats.flaggedScans += 1;
    else scanState.stats.cleanScans += 1;
    if (toolCalls.length > 0 || results.length > 0) scanState.stats.toolScans += 1;

    const scanEntry = {
      id: `dscan-${now}-${++scanState.seq}`,
      timestamp: new Date(now).toISOString(),
      sessionKey,
      rig,
      seat,
      model: context?.model || null,
      modelAgentRunId,
      status,
      loopThreshold,
      maxDistinctFiles,
      messageCount,
      toolCallCount: toolCalls.length,
      toolResultCount: results.length,
      errorResultCount: results.filter((r) => r.isError).length,
      maxErrorStreak,
      toolsUsed,
      mutatingFiles: distinctFiles.slice(0, 20),
      sensitiveHits: sensitiveHits.slice(0, 10),
      alerts: alerts.map((a) => ({
        alertType: a.alertType,
        severity: a.severity,
        summary: a.summary,
        affectedTargets: a.affectedTargets || [],
      })),
      emittedCount: emitted.length,
      dedupedCount: Math.max(0, alerts.length - emitted.length),
      recentTrace: results.slice(-15).map((r) => ({
        callId: r.callId || null,
        toolName: r.toolName,
        mutating: Boolean(r.mutating),
        target: r.target || null,
        action: r.action || null,
        isError: Boolean(r.isError),
        errorHash: r.errorHash || null,
        snippet: r.snippet || null,
      })),
      interventions: null,
    };

    scanState.items.unshift(scanEntry);
    if (scanState.items.length > MAX_SCAN_HISTORY) {
      scanState.items.length = MAX_SCAN_HISTORY;
    }

    return { emitted, scanEntry };
  } catch {
    return { emitted: [], scanEntry: null };
  }
}

export function recordScanIntervention(scanId, patch) {
  try {
    if (!scanId || !patch || typeof patch !== "object") return null;
    const state = getScanState();
    const entry = state.items.find((item) => item && item.id === scanId);
    if (!entry) return null;
    const prev = entry.interventions && typeof entry.interventions === "object"
      ? entry.interventions
      : { nudged: false, escalated: false, escalationTarget: null, reason: null };
    entry.interventions = {
      nudged: Boolean(patch.nudged ?? prev.nudged),
      escalated: Boolean(patch.escalated ?? prev.escalated),
      escalationTarget: patch.escalationTarget !== undefined ? (patch.escalationTarget || null) : prev.escalationTarget,
      reason: patch.reason !== undefined ? (patch.reason || null) : prev.reason,
    };
    return entry.interventions;
  } catch {
    return null;
  }
}

export function emitDelegationRedFlags(context = {}, body, config = {}) {
  return recordAndEmitDelegationRedFlags(context, body, config).emitted;
}
