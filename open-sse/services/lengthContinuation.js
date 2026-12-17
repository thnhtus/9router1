// Auto-continue a combo answer that hit the output cap (length / max_tokens / max_output_tokens).
// The truncated text is handed to the NEXT combo member as an assistant turn plus a
// "continue" prompt, and its output is spliced into the client's response, so one long
// answer is split across members instead of dying on one model's output limit.
// Supports OpenAI chat, Claude (/v1/messages), and OpenAI Responses (/v1/responses),
// both streaming (SSE) and non-streaming (JSON). Cut-off tool calls pass through.
// ponytail: usage of cut legs is summed into the client-visible usage (top-level token
// counts only; detail objects come from the final leg). 9Router's per-leg logging is separate.
import { parseSSELine } from "../utils/streamHelpers.js";

const MAX_HOPS = Math.max(0, parseInt(process.env.COMBO_CONTINUE_MAX_HOPS ?? "4", 10) || 0);
export const CONTINUE_PROMPT = "Your previous reply was cut off by the output limit. Continue exactly where it stopped. Do not repeat or summarize what was already written.";
export const CONTINUE_INCOMPLETE_PROMPT = "Your previous reply stopped before completing the request. Continue from where it stopped and finish the task without repeating what was already completed.";
export const CONTINUE_CORRUPTED_PROMPT = "Your previous reply was corrupted or stopped mid-tool-call before completing the request. Continue and complete the request cleanly from where it stopped.";
export const CONTINUE_BARE_LIST_PROMPT = "You only listed file paths or line ranges without reading them or completing the request. Actually inspect the files (using your tools if available) and complete the task.";
const USAGE_KEYS = [
  "prompt_tokens", "completion_tokens", "total_tokens",
  "input_tokens", "output_tokens", "cache_read_input_tokens", "cache_creation_input_tokens",
];

// Generic structural patterns for leaked / malformed text-based tool calls across providers:
// 1. Interleaved or raw @@CALL_TOOL# / TOOL_CALL# markers
// 2. Namespaced XML/pseudo-XML tool tags (atem:function_calls, antml:invoke, xai:function_call, minimax:tool_call, ...)
// 3. Special-token delimiters (<|tool_call|>, <|FunctionCallBegin|>, <｜DSML｜function_calls>, ...)
// 4. Unclosed generic tool XML (<tool_call>, <function_calls>, <invoke>, <tool_use>)
const LEAKED_TOOL_CALL_RE = /@@[^\n]{0,120}(?:CALL_TOOL|TOOL_CALL)|\b(?:CALL_TOOL|TOOL_CALL)#[0-9a-f]{1,16}\b|\b[a-z0-9_-]+:(?:function_calls?|tool_calls?)\b|<\/?[a-z0-9_-]+:(?:function_calls?|tool_calls?|invoke|tool_use|call)\b|<[|｜][^>\n]{0,40}(?:tool|call|function|invoke)[^>\n]{0,40}>|<(?:tool_call|tool_calls|function_calls?|invoke|tool_use)\b(?![\s\S]*<\/(?:tool_call|tool_calls|function_calls?|invoke|tool_use)>)/i;
// When the request supplied tools, even a closed <tool_call>...</tool_call> or trailing JSON tool-call object
// emitted as plain text (with no structured tool_calls) means the model leaked its tool call as text.
const LEAKED_TOOL_CALL_WITH_TOOLS_RE = /<(?:tool_call|tool_calls|function_calls?|tool_use)\b|<invoke\s+name=|\{\s*"(?:name|tool|function)"\s*:\s*"[a-z0-9_.:-]+"[\s\S]{0,400}"(?:arguments|args|input|parameters)"\s*:/i;
const UNCLOSED_THINKING_RE = /<(thinking|think|thought|scratchpad|reasoning)\b(?![\s\S]*<\/\1>)/i;
const REPETITION_LOOP_RE = /([^\n]{20,120})\1{4,}$/;
const INTERLEAVED_VI_RE = /[àáạảãâầấậẩẫăằắặẳẵèéẹẻẽêềếệểễìíịỉĩòóọỏõôồốộổỗơờớợởỡùúụủũưừứựửữỳýỵỷỹđ][a-z]{0,3}[A-ZÀÁẠẢÃÂẦẤẬẨẪĂẰẮẶẲẴÈÉẸẺẼÊỀẾỆỂỄÌÍỊỈĨÒÓỌỎÕÔỒỐỘỔỖƠỜỚỢỞỠÙÚỤỦŨƯỪỨỰỬỮỲÝỴỶỸĐ]/g;
const INTENT_TO_ACT_RE = /(?:^|\n|\.\s+)(?:(?:tôi|mình|em)\s+sẽ\s+(?:kiểm\s+tra|chạy|xem|sửa|đọc|tìm|thực\s+hiện|xử\s+lý)|để\s+(?:tôi|mình|em)\s+(?:kiểm\s+tra|chạy|xem|đọc|tìm)|đang\s+(?:kiểm\s+tra|chạy|xử\s+lý)|(?:let\s+me|i\s+will|i['’]ll|next,?\s+i(?:'ll|\s+will))\s+(?:check|run|inspect|read|search|look|verify|fix|audit|test|edit|update))\b/i;

const FILE_PATH_LINE_RE = /^(?:[-*]\s+)?(?:\/|\.{1,2}\/|[a-zA-Z0-9_.-]+\/)[a-zA-Z0-9_./@-]+(?::\d+(?:-\d*)?)?$/;
const RANGE_WRAP_LINE_RE = /^(?::\d+(?:-\d*)?|-\d+|\d+)$/;

function isBareFileList(leg, requestHasTools) {
  const lines = leg.split("\n").map((l) => l.trim()).filter(Boolean);
  if (!lines.length) return false;
  const isPathOrRange = (l) => FILE_PATH_LINE_RE.test(l) || RANGE_WRAP_LINE_RE.test(l);
  const tailLines = lines.length >= 3 && !isPathOrRange(lines[0]) && lines[0].length < 100 && !/```/.test(lines[0])
    ? lines.slice(1)
    : lines;
  if (!tailLines.every(isPathOrRange)) return false;
  const pathCount = tailLines.filter((l) => FILE_PATH_LINE_RE.test(l)).length;
  if (pathCount === 0) return false;
  const hasLineRanges = tailLines.some((l) => /:\d+(?:-\d*)?$|^-\d+$/.test(l));
  return requestHasTools || hasLineRanges;
}

function isUnclosedJson(text) {
  const s = text.trimStart();
  if (s.length < 10 || (s[0] !== "{" && s[0] !== "[")) return false;
  let depth = 0, inStr = false, esc = false;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (esc) { esc = false; continue; }
    if (ch === "\\" && inStr) { esc = true; continue; }
    if (ch === '"') { inStr = !inStr; continue; }
    if (inStr) continue;
    if (ch === "{" || ch === "[") depth++;
    else if (ch === "}" || ch === "]") depth--;
  }
  return inStr || depth > 0;
}

/**
 * Strip leaked text-based tool-call blocks (e.g. atem:function_calls... or <tool_call>...)
 * when merging a recovered non-stream JSON response or building continuation context.
 */
export function stripLeakedToolCalls(text) {
  if (typeof text !== "string" || !text) return text;
  return text
    .replace(/\b[a-z0-9_-]+:function_calls[\s\S]*?(?:<\/[a-z0-9_-]+:function_calls>|$)/gi, "")
    .replace(/<(tool_call|tool_calls|function_calls?|invoke|tool_use)\b[\s\S]*?(?:<\/\1>|$)/gi, "")
    .replace(/<[|｜][^>\n]{0,40}(?:tool|call|function|invoke)[^>\n]{0,40}>/gi, "")
    .replace(/@@[^\n]{0,120}(?:CALL_TOOL|TOOL_CALL)[^\n]*/gi, "")
    .trim();
}

/**
 * Detect whether a response that stopped with a normal finish reason (or EOF)
 * actually stopped mid-work / mid-tool-call / corrupted without completing the request.
 * Returns a reason string or null when the response looks complete.
 */
export function detectIncompleteStop(input, opts = {}) {
  const {
    legText = typeof input === "string" ? input : "",
    fullText = typeof input === "string" ? input : "",
    requestHasTools = false,
    sawReasoning = false,
  } = typeof input === "object" && input !== null ? input : { legText: input, fullText: input, ...opts };

  const leg = typeof legText === "string" ? legText.trimEnd() : "";
  const full = typeof fullText === "string" ? fullText.trimEnd() : "";
  if (!leg) return sawReasoning ? "reasoning_only" : null;

  // 1. Leaked, interleaved, or unclosed text-based tool-call markers
  if (LEAKED_TOOL_CALL_RE.test(leg)) return "leaked_tool_call";
  if (requestHasTools && LEAKED_TOOL_CALL_WITH_TOOLS_RE.test(leg)) return "leaked_tool_call";

  // 2. Unclosed reasoning/thinking tag
  if (UNCLOSED_THINKING_RE.test(full)) return "unclosed_thinking";

  // 3. Unclosed fenced code block across the accumulated response
  const fenceCount = full.match(/^[ \t]*```/gm)?.length ?? 0;
  if (fenceCount % 2 === 1) return "unclosed_code_fence";

  // 4. Unclosed inline backtick at the tail of this leg (e.g. "Đã chạy audit script `scriptsash")
  const legWithoutFences = leg.replace(/```[\s\S]*?```/g, "");
  const lastLine = legWithoutFences.split("\n").filter((l) => l.trim().length > 0).pop() || "";
  const backtickCount = lastLine.match(/`/g)?.length ?? 0;
  if (backtickCount % 2 === 1 && /`[^`\n.!?]+$/.test(lastLine)) return "unclosed_backtick";

  // 5. Corrupted / interleaved prose tokens (e.g. concurrent stream collision in Vietnamese prose)
  const prose = legWithoutFences.replace(/`[^`\n]*`/g, "");
  const interleavedMatches = prose.match(INTERLEAVED_VI_RE)?.length ?? 0;
  if (interleavedMatches >= 2 || (interleavedMatches === 1 && /[a-zA-ZÀ-ỹ0-9]$/.test(lastLine.trim()))) {
    return "interleaved_text";
  }

  // 6. Degenerate repetition loop at the tail
  if (REPETITION_LOOP_RE.test(leg)) return "repetition_loop";

  // 7. Abrupt mid-clause / mid-expression / empty-list-item / broken-link cutoff at the end of this leg
  if (/[,;(\[{:]$/.test(leg) || /\]\($/.test(leg)) return "abrupt_cutoff";
  if (/(?:^|\n)[ \t]*(?:\d+\.|[-*]|#{1,6})$/.test(leg)) return "abrupt_cutoff";

  // 8. Truncated JSON payload (unbalanced braces/brackets or unclosed string)
  if (isUnclosedJson(leg)) return "unclosed_json";

  // 9. Bare list of file paths / line ranges (model planned reads as text instead of invoking tools)
  if (isBareFileList(leg, requestHasTools)) return "bare_file_list";

  // 10. Long prose paragraph ending mid-sentence on a plain word with no terminal punctuation
  const trimmedLine = lastLine.trim();
  if (
    trimmedLine.length >= 80 &&
    !/^(?:#{1,6}\s|[-*+]\s|\d+\.\s|>\s|\|)/.test(trimmedLine) &&
    !/https?:\/\/\S+$/.test(trimmedLine) &&
    /[a-zA-ZÀ-ỹ0-9]$/.test(trimmedLine)
  ) {
    return "mid_sentence_cutoff";
  }

  // 10. In tool-enabled agentic requests, a turn whose tail announces an immediate action
  //     ("Tôi sẽ kiểm tra...", "Let me check...") without asking a question or emitting tool calls.
  if (requestHasTools && !/\?$/.test(leg)) {
    const tail = leg.slice(-260);
    if (!/```/.test(tail) && INTENT_TO_ACT_RE.test(tail)) return "stalled_intent";
  }

  return null;
}

// Length of the longest prefix of `next` that `prev` already ends with (models often
// restart the cut-off word: "fourte" + "fourteen"). Min 4 chars to avoid eating real text.
export function overlap(prev, next) {
  for (let k = Math.min(prev.length, next.length, 200); k >= 4; k--) {
    if (prev.endsWith(next.slice(0, k))) return k;
  }
  return 0;
}

// Continuations often open with blank lines; fold them into one space so the seam reads as one answer,
// unless the continuation starts with a markdown block (code fence, heading, list) that requires a line break.
const stripSeamNewlines = (prev, s) => {
  if (/^\n+(?:```|#{1,6}\s|[-*]\s|\d+\.\s)/.test(s)) return prev && !/\n$/.test(prev) ? s.replace(/^\n+/, "\n") : s.replace(/^\n+/, "");
  return s.replace(/^\n+/, /\s$/.test(prev) || !prev ? "" : " ");
};

export function joinSeam(prev, next) {
  const s = stripSeamNewlines(prev, next);
  return prev + s.slice(overlap(prev, s));
}

// Sum token counts of two usage objects; `b` supplies every other field.
export function addUsage(a, b) {
  if (!a || typeof a !== "object") return b;
  if (!b || typeof b !== "object") return a;
  const out = { ...b };
  for (const k of USAGE_KEYS) {
    if (typeof a[k] === "number" || typeof b[k] === "number") out[k] = (a[k] || 0) + (b[k] || 0);
  }
  // A leg may omit total_tokens; recompute so the sum stays consistent.
  if (typeof out.total_tokens === "number") {
    const inT = out.prompt_tokens ?? out.input_tokens, outT = out.completion_tokens ?? out.output_tokens;
    if (typeof inT === "number" && typeof outT === "number") out.total_tokens = inT + outT;
  }
  return out;
}

function continuationPromptFor(reason) {
  if (!reason || reason === "length") return CONTINUE_PROMPT;
  if (reason === "leaked_tool_call") return CONTINUE_CORRUPTED_PROMPT;
  if (reason === "bare_file_list") return CONTINUE_BARE_LIST_PROMPT;
  return CONTINUE_INCOMPLETE_PROMPT;
}

function buildContBody(body, text, stream, reason = "length") {
  // Cut before any answer text (e.g. a thinking-only runaway): nothing to continue, so the
  // next member retries the original request.
  if (!text) return stream !== undefined ? { ...body, stream } : body;
  const assistantText = reason === "leaked_tool_call" ? stripLeakedToolCalls(text) : text;
  if (!assistantText) return stream !== undefined ? { ...body, stream } : body;
  const prompt = continuationPromptFor(reason);
  if (Array.isArray(body.messages)) {
    return {
      ...body,
      ...(stream !== undefined ? { stream } : {}),
      messages: [...body.messages, { role: "assistant", content: assistantText }, { role: "user", content: prompt }],
    };
  }
  const prev = Array.isArray(body.input)
    ? body.input
    : [{ type: "message", role: "user", content: [{ type: "input_text", text: String(body.input) }] }];
  return {
    ...body,
    ...(stream !== undefined ? { stream } : {}),
    input: [
      ...prev,
      { type: "message", role: "assistant", content: [{ type: "output_text", text: assistantText }] },
      { type: "message", role: "user", content: [{ type: "input_text", text: prompt }] },
    ],
  };
}

const hasContinuationInput = (body) => Array.isArray(body?.messages) || body?.input !== undefined;

// Why a length stop is passed through to the client instead of continued (logged so the cause is visible).
const bailReason = (hasTools, maxHops) => (hasTools ? "cut-off tool call" : `hop limit ${maxHops} reached`);

export function continueOnLength(response, { body, models, from, handleSingleModel, log, maxHops = MAX_HOPS, maxAddedMs = 0, onHops = null }) {
  if (!response?.body || maxHops <= 0 || !hasContinuationInput(body) || !models?.length) return response;
  // Client cap set: do not continue past the requested max_tokens / max_completion_tokens.
  if (Number(body?.max_tokens ?? body?.max_completion_tokens ?? 0) > 0) return response;
  const startedAt = Date.now();
  const enc = new TextEncoder();
  const requestHasTools = Array.isArray(body?.tools) && body.tools.length > 0;
  let reader = response.body.getReader();
  let dec = new TextDecoder();
  let buf = "", text = "", legText = "", prevLegText = "", hasTools = false, cut = false, cutReason = "length", hops = 0, seam = false;
  let legSawFinish = false, legSawReasoning = false, legFmt = null;
  let carried = null, legUsage = null, pendingEvent = null, dropped = false, lastFinish = null;
  let maxIdx = -1, idxOffset = 0, seq = -1, completedItems = [], legItemsStart = 0;

  const formatData = (obj) => (pendingEvent ? `${pendingEvent}\n` : "") + `data: ${JSON.stringify(obj)}`;
  const trimSeam = (s) => {
    if (!seam || !s) return s;
    s = stripSeamNewlines(text, s);
    if (!s.trim()) return s; // whitespace-only chunk: keep waiting for real text
    seam = false;
    const k = overlap(text, s);
    return k ? s.slice(k) : s;
  };
  const stopReasonFor = (isLengthLimit, isNormalStop) => {
    if (hasTools) return null;
    if (hops > 0 && legText.trim() && legText.trim() === prevLegText) return null;
    if (isLengthLimit) return "length";
    if (isNormalStop) return detectIncompleteStop({ legText, fullText: text, requestHasTools, sawReasoning: legSawReasoning });
    return null;
  };

  const handleOpenAI = (line, obj) => {
    if (cut) { if (obj?.usage) carried = addUsage(carried, obj.usage); return null; }
    if (obj?.done) {
      if (!legSawFinish && !hasTools && legText.trim().length > 0 && hops < maxHops) {
        cutReason = "eof";
        lastFinish = null;
        cut = true;
        return null;
      }
      if (!carried) return line;
      const trailer = `data: ${JSON.stringify({ id: "chatcmpl-cont", object: "chat.completion.chunk", choices: [], usage: carried })}\n\n`;
      carried = null;
      return trailer + line;
    }
    let dirty = false;
    if (carried && obj?.usage && !obj.done) {
      obj.usage = addUsage(carried, obj.usage);
      carried = null;
      dirty = true;
      if (!Array.isArray(obj.choices)) return `data: ${JSON.stringify(obj)}`;
    }
    if (!obj || !Array.isArray(obj.choices)) return line;
    legFmt = "openai";
    for (const c of obj.choices) {
      const d = c.delta || {};
      if (typeof d.content === "string" && d.content) {
        const trimmed = trimSeam(d.content);
        if (trimmed !== d.content) { d.content = trimmed; dirty = true; }
        text += d.content;
        legText += d.content;
      }
      if (d.tool_calls?.length) hasTools = true;
      if (d.reasoning_content || d.reasoning) legSawReasoning = true;
    }
    const choice = obj.choices[0];
    if (choice?.finish_reason) legSawFinish = true;
    const reason = stopReasonFor(
      choice?.finish_reason === "length",
      choice?.finish_reason === "stop" || choice?.finish_reason === "end_turn"
    );
    if (!reason || hops >= maxHops) {
      if (choice?.finish_reason === "length") log?.warn?.("COMBO", `length not continued: ${bailReason(hasTools, maxHops)}`);
      else if (reason) log?.warn?.("COMBO", `${reason} not continued: ${bailReason(hasTools, maxHops)}`);
      return dirty ? `data: ${JSON.stringify(obj)}` : line;
    }
    cutReason = reason;
    lastFinish = { fmt: "openai", obj, origReason: choice.finish_reason };
    cut = true;
    choice.finish_reason = null;
    if (obj.usage) { carried = addUsage(carried, obj.usage); delete obj.usage; }
    return `data: ${JSON.stringify(obj)}\n`;
  };

  const handleClaude = (obj) => {
    if (cut) return null;
    legFmt = "claude";
    if (obj.type === "message_start") {
      const u = obj.message?.usage;
      if (u) legUsage = { ...u, output_tokens: 0 };
      return hops > 0 ? null : formatData(obj);
    }
    if (obj.type === "content_block_start" || obj.type === "content_block_delta" || obj.type === "content_block_stop") {
      if (typeof obj.index === "number") { obj.index += idxOffset; maxIdx = Math.max(maxIdx, obj.index); }
      if (obj.type === "content_block_start" && obj.content_block?.type === "tool_use") hasTools = true;
      if ((obj.type === "content_block_start" && obj.content_block?.type === "thinking") ||
          (obj.type === "content_block_delta" && obj.delta?.type === "thinking_delta")) {
        legSawReasoning = true;
      }
      if (obj.type === "content_block_delta" && obj.delta?.type === "text_delta" && typeof obj.delta.text === "string") {
        obj.delta.text = trimSeam(obj.delta.text);
        text += obj.delta.text;
        legText += obj.delta.text;
      }
      return formatData(obj);
    }
    if (obj.type === "message_stop" && !legSawFinish && !hasTools && legText.trim().length > 0 && hops < maxHops) {
      cutReason = "eof";
      lastFinish = null;
      cut = true;
      return null;
    }
    if (obj.type === "message_delta") {
      legSawFinish = true;
      const mergedLeg = legUsage ? { ...legUsage, ...obj.usage } : obj.usage;
      const reason = stopReasonFor(
        obj.delta?.stop_reason === "max_tokens",
        obj.delta?.stop_reason === "end_turn" || obj.delta?.stop_reason === "stop"
      );
      if (reason && hops < maxHops) {
        carried = addUsage(carried, mergedLeg);
        cutReason = reason;
        lastFinish = { fmt: "claude", event: pendingEvent, obj, origReason: obj.delta?.stop_reason };
        cut = true;
        return null;
      }
      if (obj.delta?.stop_reason === "max_tokens") log?.warn?.("COMBO", `max_tokens not continued: ${bailReason(hasTools, maxHops)}`);
      else if (reason) log?.warn?.("COMBO", `${reason} not continued: ${bailReason(hasTools, maxHops)}`);
      if (carried || mergedLeg) { obj.usage = addUsage(carried, mergedLeg); carried = null; }
      return formatData(obj);
    }
    return formatData(obj);
  };

  const handleResponses = (obj) => {
    if (cut) return null;
    legFmt = "responses";
    const emit = (o) => {
      if (typeof o.sequence_number === "number") o.sequence_number = ++seq;
      return formatData(o);
    };
    if (obj.type === "response.created" || obj.type === "response.in_progress") return hops > 0 ? null : emit(obj);
    if (typeof obj.output_index === "number") { obj.output_index += idxOffset; maxIdx = Math.max(maxIdx, obj.output_index); }
    if ((obj.type === "response.output_item.added" || obj.type === "response.output_item.done") &&
        (obj.item?.type === "function_call" || obj.item?.type === "custom_tool_call")) {
      hasTools = true;
    }
    if ((obj.type === "response.output_item.added" || obj.type === "response.output_item.done") &&
        obj.item?.type === "reasoning") {
      legSawReasoning = true;
    }
    if (obj.type === "response.output_text.delta" && typeof obj.delta === "string") {
      obj.delta = trimSeam(obj.delta);
      text += obj.delta;
      legText += obj.delta;
    }
    if (obj.type === "response.output_item.done" && obj.item) completedItems.push(obj.item);
    if (obj.type === "response.completed" || obj.type === "response.incomplete" || obj.type === "response.failed") {
      legSawFinish = true;
    }
    const reason = stopReasonFor(
      obj.type === "response.incomplete" && obj.response?.incomplete_details?.reason === "max_output_tokens",
      obj.type === "response.completed"
    );
    if (reason && hops < maxHops) {
      carried = addUsage(carried, obj.response?.usage);
      if (!completedItems.length && Array.isArray(obj.response?.output)) completedItems = [...obj.response.output];
      cutReason = reason;
      lastFinish = { fmt: "responses", event: pendingEvent, obj };
      cut = true;
      return null;
    }
    if (obj.type === "response.incomplete" && obj.response?.incomplete_details?.reason === "max_output_tokens") {
      log?.warn?.("COMBO", `max_output_tokens not continued: ${bailReason(hasTools, maxHops)}`);
    } else if (reason) {
      log?.warn?.("COMBO", `${reason} not continued: ${bailReason(hasTools, maxHops)}`);
    }
    if ((obj.type === "response.completed" || obj.type === "response.incomplete") && obj.response) {
      if (carried) { obj.response.usage = addUsage(carried, obj.response.usage || {}); carried = null; }
      if (hops > 0 && completedItems.length && Array.isArray(obj.response.output)) {
        const items = completedItems.length === legItemsStart ? [...completedItems, ...obj.response.output] : completedItems;
        obj.response.output = items;
      }
    }
    return emit(obj);
  };

  const processLine = (rawLine) => {
    const line = rawLine.endsWith("\r") ? rawLine.slice(0, -1) : rawLine;
    if (line.startsWith("event:")) { pendingEvent = line; return null; }
    if (line === "") {
      if (dropped) { dropped = false; return null; }
      return "";
    }
    const obj = line.startsWith("data:") ? parseSSELine(line) : null;
    if (!obj) { pendingEvent = null; return cut ? null : line; }
    let out;
    if (!obj.done && typeof obj.type === "string" && !Array.isArray(obj.choices)) {
      out = obj.type.startsWith("response.") ? handleResponses(obj) : handleClaude(obj);
    } else {
      out = handleOpenAI(line, obj);
    }
    pendingEvent = null;
    if (out === null) { dropped = true; return null; }
    dropped = false;
    return out;
  };

  const emitFailedTail = (ctrl) => {
    if (lastFinish?.fmt === "claude") {
      if (carried) lastFinish.obj.usage = carried;
      const ev = lastFinish.event ? `${lastFinish.event}\n` : "event: message_delta\n";
      ctrl.enqueue(enc.encode(`${ev}data: ${JSON.stringify(lastFinish.obj)}\n\nevent: message_stop\ndata: {"type":"message_stop"}\n\n`));
    } else if (lastFinish?.fmt === "responses") {
      if (typeof lastFinish.obj.sequence_number === "number") lastFinish.obj.sequence_number = ++seq;
      if (carried && lastFinish.obj.response) lastFinish.obj.response.usage = carried;
      if (completedItems.length && Array.isArray(lastFinish.obj.response?.output)) lastFinish.obj.response.output = completedItems;
      const ev = lastFinish.event ? `${lastFinish.event}\n` : "event: response.incomplete\n";
      ctrl.enqueue(enc.encode(`${ev}data: ${JSON.stringify(lastFinish.obj)}\n\n`));
    } else if (lastFinish?.obj) {
      lastFinish.obj.choices[0].finish_reason = lastFinish.origReason || "length";
      if (carried) lastFinish.obj.usage = carried;
      ctrl.enqueue(enc.encode(`data: ${JSON.stringify(lastFinish.obj)}\n\ndata: [DONE]\n\n`));
    } else if (legFmt === "openai") {
      ctrl.enqueue(enc.encode(`data: [DONE]\n\n`));
    } else if (legFmt === "claude") {
      ctrl.enqueue(enc.encode(`event: message_stop\ndata: {"type":"message_stop"}\n\n`));
    }
  };

  const nextLeg = async () => {
    // Spec 035 FR-005: hard wall-clock bound across all continuation legs. 0 = unlimited
    // (existing behaviour); the panel/plan-execute path opts into a bound.
    if (maxAddedMs > 0 && Date.now() - startedAt >= maxAddedMs) {
      log?.warn?.("COMBO", `continuation time budget ${maxAddedMs}ms reached, ending with ${cutReason}`);
      return false;
    }
    hops++;
    try { onHops?.(hops, cutReason); } catch { /* tracing must never break the stream */ }
    const contBody = buildContBody(body, text, undefined, cutReason);
    const maxAttempts = models.length > 1 ? models.length - 1 : 1;
    let res = null;
    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      const model = models[(from + hops + attempt) % models.length];
      log?.info?.("COMBO", `finish_reason=${cutReason} → continuing on ${model} (hop ${hops}/${maxHops}, ${text.length} chars so far)`);
      const candidate = await Promise.resolve(handleSingleModel(contBody, model)).catch(() => null);
      const ct = candidate?.headers?.get?.("content-type") || "";
      if (candidate?.ok && candidate.body && ct.includes("text/event-stream")) {
        res = candidate;
        break;
      }
      log?.warn?.("COMBO", `continuation on ${model} failed (${candidate?.status ?? "error"})`);
      candidate?.body?.cancel?.().catch(() => {});
    }
    if (!res) {
      log?.warn?.("COMBO", `all continuation candidates failed, ending with ${cutReason}`);
      return false;
    }
    reader = res.body.getReader();
    dec = new TextDecoder();
    buf = "";
    prevLegText = legText.trim();
    legText = "";
    legSawFinish = false;
    legSawReasoning = false;
    hasTools = false;
    cut = false;
    seam = true;
    legUsage = null;
    pendingEvent = null;
    dropped = false;
    idxOffset = maxIdx + 1;
    legItemsStart = completedItems.length;
    return true;
  };

  const stream = new ReadableStream({
    async pull(ctrl) {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) {
          const tail = buf ? processLine(buf) : null;
          buf = "";
          if (tail !== null) ctrl.enqueue(enc.encode(tail + "\n"));
          if (!cut && !legSawFinish && !hasTools && legText.trim().length > 0 && hops < maxHops) {
            cut = true;
            cutReason = "eof";
            lastFinish = null;
          }
          if (cut && (await nextLeg())) continue;
          if (cut) emitFailedTail(ctrl);
          ctrl.close();
          return;
        }
        buf += dec.decode(value, { stream: true });
        const lines = buf.split("\n");
        buf = lines.pop();
        const out = lines.map(processLine).filter((l) => l !== null);
        if (out.length) { ctrl.enqueue(enc.encode(out.join("\n") + "\n")); return; }
      }
    },
    cancel(reason) { reader.cancel(reason).catch(() => {}); },
  });
  return new Response(stream, { status: response.status, statusText: response.statusText, headers: response.headers });
}

function inspectJsonLeg(json, requestHasTools = false, prevText = "") {
  if (!json || typeof json !== "object") return null;
  const check = (isLength, isNormalStop, hasTools, piece, sawReasoning = false) => {
    if (hasTools) return null;
    if (isLength) return "length";
    if (isNormalStop) {
      const fullText = prevText ? joinSeam(prevText, piece) : piece;
      return detectIncompleteStop({ legText: piece, fullText, requestHasTools, sawReasoning });
    }
    return null;
  };
  if (Array.isArray(json.choices) && json.choices[0]?.message) {
    const c = json.choices[0];
    const piece = typeof c.message.content === "string" ? c.message.content : "";
    const hasTools = Boolean(c.message.tool_calls?.length);
    const sawReasoning = Boolean(c.message.reasoning_content || c.message.reasoning);
    const reason = check(c.finish_reason === "length", c.finish_reason === "stop" || c.finish_reason === "end_turn", hasTools, piece, sawReasoning);
    return { fmt: "openai", piece, usage: json.usage, truncated: Boolean(reason), cutReason: reason };
  }
  if (json.type === "message" && Array.isArray(json.content)) {
    const piece = json.content.filter((b) => b?.type === "text").map((b) => b.text || "").join("");
    const hasTools = json.content.some((b) => b?.type === "tool_use");
    const sawReasoning = json.content.some((b) => b?.type === "thinking");
    const reason = check(json.stop_reason === "max_tokens", json.stop_reason === "end_turn" || json.stop_reason === "stop", hasTools, piece, sawReasoning);
    return { fmt: "claude", piece, usage: json.usage, truncated: Boolean(reason), cutReason: reason };
  }
  if (json.object === "response" && Array.isArray(json.output)) {
    const piece = json.output.flatMap((o) => (o?.type === "message" && Array.isArray(o.content)
      ? o.content.filter((c) => c?.type === "output_text" || c?.type === "text").map((c) => c.text || "")
      : [])).join("");
    const hasTools = json.output.some((o) => o?.type === "function_call" || o?.type === "custom_tool_call");
    const sawReasoning = json.output.some((o) => o?.type === "reasoning");
    const isLen = (json.status === "incomplete" && json.incomplete_details?.reason === "max_output_tokens") || json.status === "length";
    const reason = check(isLen, json.status === "completed", hasTools, piece, sawReasoning);
    return { fmt: "responses", piece, usage: json.usage, truncated: Boolean(reason), cutReason: reason };
  }
  return null;
}

function mergeJsonResult(first, last, fmt, text, usage) {
  if (fmt === "openai") {
    const fc = first.choices[0];
    const lastCalls = last.choices[0]?.message?.tool_calls;
    return {
      ...first,
      choices: [{
        ...fc,
        message: { ...fc.message, content: text, ...(lastCalls?.length ? { tool_calls: lastCalls } : {}) },
        finish_reason: last.choices[0].finish_reason,
      }],
      ...(usage ? { usage } : {}),
    };
  }
  if (fmt === "claude") {
    const nonText = first.content.filter((b) => b?.type !== "text");
    const lastTools = Array.isArray(last.content) ? last.content.filter((b) => b?.type === "tool_use") : [];
    return { ...first, content: [...nonText, { type: "text", text }, ...lastTools], stop_reason: last.stop_reason, ...(usage ? { usage } : {}) };
  }
  const nonMsg = first.output.filter((o) => o?.type !== "message");
  const lastTools = Array.isArray(last.output) ? last.output.filter((o) => o?.type === "function_call" || o?.type === "custom_tool_call") : [];
  const msgOut = { type: "message", role: "assistant", content: [{ type: "output_text", text, annotations: [] }] };
  const merged = { ...first, output: [...nonMsg, msgOut, ...lastTools], status: last.status, ...(usage ? { usage } : {}) };
  if (last.incomplete_details) merged.incomplete_details = last.incomplete_details;
  else delete merged.incomplete_details;
  return merged;
}

// Non-stream counterpart (OpenAI chat, Claude, Responses JSON). Loops over legs and merges.
export async function continueJsonOnLength(response, { body, models, from, handleSingleModel, log, maxHops = MAX_HOPS, maxAddedMs = 0, onHops = null }) {
  const ct = response?.headers?.get?.("content-type") || "";
  if (!ct.includes("application/json") || maxHops <= 0 || !hasContinuationInput(body) || !models?.length) return response;
  // Client cap set: do not continue past the requested max_tokens / max_completion_tokens.
  if (Number(body?.max_tokens ?? body?.max_completion_tokens ?? 0) > 0) return response;
  const startedAt = Date.now();
  const requestHasTools = Array.isArray(body?.tools) && body.tools.length > 0;
  const first = await response.clone().json().catch(() => null);
  const firstLeg = inspectJsonLeg(first, requestHasTools);
  if (!firstLeg?.truncated) {
    if (firstLeg && (first?.choices?.[0]?.finish_reason === "length" || first?.stop_reason === "max_tokens" || first?.status === "incomplete")) {
      log?.warn?.("COMBO", "length not continued: cut-off tool call");
    }
    return response;
  }
  response.body?.cancel?.().catch(() => {});

  let json = first, leg = firstLeg, text = "", usage = null, hops = 0, hadLeakedToolCall = false;
  for (;;) {
    text = hops ? joinSeam(text, leg.piece) : leg.piece;
    usage = addUsage(usage, leg.usage);
    if (leg.cutReason === "leaked_tool_call") hadLeakedToolCall = true;
    if (!leg.truncated || hops >= maxHops) break;
    if (maxAddedMs > 0 && Date.now() - startedAt >= maxAddedMs) {
      log?.warn?.("COMBO", `continuation time budget ${maxAddedMs}ms reached, ending with ${leg.cutReason || "length"}`);
      break;
    }
    hops++;
    try { onHops?.(hops, leg.cutReason || "length"); } catch { /* tracing must never break the loop */ }
    const reason = leg.cutReason || "length";
    const contBody = buildContBody(body, text, false, reason);
    const maxAttempts = models.length > 1 ? models.length - 1 : 1;
    let next = null, nextLeg = null;
    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      const model = models[(from + hops + attempt) % models.length];
      log?.info?.("COMBO", `finish_reason=${reason} → continuing on ${model} (hop ${hops}/${maxHops}, ${text.length} chars so far)`);
      const res = await Promise.resolve(handleSingleModel(contBody, model)).catch(() => null);
      const candidate = res?.ok ? await res.json().catch(() => null) : null;
      const candLeg = inspectJsonLeg(candidate, requestHasTools, text);
      if (candLeg && candLeg.fmt === firstLeg.fmt) {
        next = candidate;
        nextLeg = candLeg;
        break;
      }
      log?.warn?.("COMBO", `continuation on ${model} failed (${res?.status ?? "error"})`);
    }
    if (!nextLeg) {
      log?.warn?.("COMBO", `all continuation candidates failed, ending with ${reason}`);
      break;
    }
    json = next;
    leg = nextLeg;
  }

  const finalText = hadLeakedToolCall && hops > 0 ? stripLeakedToolCalls(text) : text;
  const merged = mergeJsonResult(first, json, firstLeg.fmt, finalText, usage);
  return new Response(JSON.stringify(merged), { status: response.status, headers: { "Content-Type": "application/json" } });
}
