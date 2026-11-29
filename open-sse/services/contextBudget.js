// Context budget: keep large agentic prompts under a token ceiling without breaking
// tool_call/tool_result pairing. We never delete messages (that breaks pairing) and
// never split requests across models (sequential/stateful). Instead we fold OLD
// tool-result content down to a cap, keeping the most recent N tool results
// verbatim so the model can still act on what it just read.
//
// ponytail: only folds tool-result content; assistant turns and system prompt are
// untouched. If more reduction is needed, add history folding (summarize old turns)
// as a second pass behind an env flag.

const DEFAULT_BUDGET_TOKENS = parseInt(process.env.CONTEXT_BUDGET_TOKENS || "60000", 10) || 60000;
const DEFAULT_KEEP_TOOL_RESULTS = parseInt(process.env.CONTEXT_BUDGET_KEEP_TOOL_RESULTS || "8", 10) || 8;
const DEFAULT_FOLD_CAP_CHARS = parseInt(process.env.CONTEXT_BUDGET_FOLD_CAP || "1500", 10) || 1500;
const DEFAULT_HISTORY_CAP_CHARS = parseInt(process.env.CONTEXT_BUDGET_HISTORY_CAP || "1200", 10) || 1200;
const DEFAULT_KEEP_HISTORY = parseInt(process.env.CONTEXT_BUDGET_KEEP_HISTORY || "6", 10) || 6;
const FOLD_MARKER = "\n...[truncated by context-budget: old tool result]";
const HISTORY_FOLD_MARKER = "\n...[truncated by context-budget: older turn]";

export function estimateTokens(body) {
  if (!body) return 0;
  try {
    const text = JSON.stringify(body);
    return Math.ceil(text.length / 4);
  } catch {
    return 0;
  }
}

function isToolResultMessage(m) {
  if (!m || typeof m !== "object") return false;
  if (m.role === "tool") return true;
  if (Array.isArray(m.content)) {
    return m.content.some((p) => p && (p.type === "tool_result" || p.type === "function_call_output" || p.type === "tool_use_result"));
  }
  if (m.type === "function_call_output") return true;
  return false;
}

function foldString(s, cap) {
  if (typeof s !== "string" || s.length <= cap) return s;
  return s.slice(0, cap) + FOLD_MARKER;
}

function foldHistoryString(s, cap) {
  if (typeof s !== "string" || s.length <= cap) return s;
  return s.slice(0, cap) + HISTORY_FOLD_MARKER;
}

function foldMessage(m, cap) {
  if (!m || typeof m !== "object") return false;
  let changed = false;
  if (typeof m.content === "string" && isToolResultMessage(m)) {
    const next = foldString(m.content, cap);
    if (next !== m.content) { m.content = next; changed = true; }
  } else if (Array.isArray(m.content)) {
    for (const part of m.content) {
      if (!part || typeof part !== "object") continue;
      if (part.type === "tool_result" && typeof part.content === "string") {
        const next = foldString(part.content, cap);
        if (next !== part.content) { part.content = next; changed = true; }
      } else if (part.type === "tool_result" && typeof part.text === "string") {
        const next = foldString(part.text, cap);
        if (next !== part.text) { part.text = next; changed = true; }
      } else if (typeof part.text === "string" && isToolResultMessage(m)) {
        const next = foldString(part.text, cap);
        if (next !== part.text) { part.text = next; changed = true; }
      }
    }
  }
  if (m.type === "function_call_output" && typeof m.output === "string") {
    const next = foldString(m.output, cap);
    if (next !== m.output) { m.output = next; changed = true; }
  }
  return changed;
}

// A message that must stay whole: dropping or truncating it breaks tool_call/tool_result
// pairing or removes the instructions the run depends on.
function isPairedOrInstruction(m) {
  if (!m || typeof m !== "object") return true;
  if (m.role === "system" || m.role === "developer") return true;
  if (isToolResultMessage(m)) return true;
  if (Array.isArray(m.tool_calls) && m.tool_calls.length) return true;
  if (Array.isArray(m.content) && m.content.some((p) => p && (p.type === "tool_use" || p.type === "tool_result"))) return true;
  return false;
}

// Second pass: older *conversation* turns (user asks + assistant prose) are what makes an
// agentic prompt reach ~100k tokens — tool results alone rarely add up. Truncating them to
// a cap keeps the gist and the ordering while cutting the prompt the provider queues.
function foldHistoryTurn(m, cap) {
  let changed = false;
  if (typeof m.content === "string") {
    const next = foldHistoryString(m.content, cap);
    if (next !== m.content) { m.content = next; changed = true; }
  } else if (Array.isArray(m.content)) {
    for (const part of m.content) {
      if (!part || typeof part !== "object") continue;
      if (typeof part.text === "string") {
        const next = foldHistoryString(part.text, cap);
        if (next !== part.text) { part.text = next; changed = true; }
      }
    }
  }
  return changed;
}

// Returns { before, after, folded, foldedToolResults, foldedHistory, applied }
export function applyContextBudget(body, opts = {}) {
  const budget = opts.budgetTokens || DEFAULT_BUDGET_TOKENS;
  const keep = opts.keepToolResults || DEFAULT_KEEP_TOOL_RESULTS;
  const cap = opts.foldCapChars || DEFAULT_FOLD_CAP_CHARS;
  const foldHistory = opts.foldHistory !== false;
  const historyCap = opts.historyCapChars || DEFAULT_HISTORY_CAP_CHARS;
  const keepHistory = opts.keepHistory ?? DEFAULT_KEEP_HISTORY;
  const before = estimateTokens(body);
  if (before <= budget) return { before, after: before, folded: 0, foldedToolResults: 0, foldedHistory: 0, applied: false };

  const messages = Array.isArray(body?.messages) ? body.messages
    : Array.isArray(body?.input) ? body.input
    : null;
  if (!messages || messages.length === 0) return { before, after: before, folded: 0, foldedToolResults: 0, foldedHistory: 0, applied: false };

  // Pass 1 — identify tool-result message indices; keep the last `keep` verbatim.
  const toolIdx = [];
  for (let i = 0; i < messages.length; i++) if (isToolResultMessage(messages[i])) toolIdx.push(i);
  const foldSet = new Set(toolIdx.slice(0, Math.max(0, toolIdx.length - keep)));

  let foldedToolResults = 0;
  for (const i of foldSet) {
    if (foldMessage(messages[i], cap)) foldedToolResults++;
  }

  // Pass 2 — fold older plain turns, keeping the trailing `keepHistory` verbatim so the
  // current work stays intact. Indices are re-walked after pass 1 so a message already
  // folded as a tool result is not touched twice.
  let foldedHistory = 0;
  if (foldHistory && estimateTokens(body) > budget) {
    const turnIdx = [];
    for (let i = 0; i < messages.length; i++) {
      const m = messages[i];
      if (!m || typeof m !== "object") continue;
      if (isPairedOrInstruction(m)) continue;
      if (foldSet.has(i)) continue;
      turnIdx.push(i);
    }
    const historySet = turnIdx.slice(0, Math.max(0, turnIdx.length - keepHistory));
    for (const i of historySet) {
      if (foldHistoryTurn(messages[i], historyCap)) foldedHistory++;
    }
  }

  const after = estimateTokens(body);
  const folded = foldedToolResults + foldedHistory;
  return { before, after, folded, foldedToolResults, foldedHistory, applied: folded > 0 };
}
