// Detect a streamed completion that finished without ever producing usable
// content, so handleComboChat can fall through to the next candidate instead of
// returning a 200 that carries nothing.
//
// Why this exists: Gemini aborts a generation with finishReason MALFORMED_FUNCTION_CALL
// (the model attempts a native function call the API can't serialize). Upstream still
// returns HTTP 200 and streams a terminal frame with empty content, which the translator
// maps to finish_reason "stop". The combo's HTTP-status check then logs "succeeded" and
// the empty response reaches the client.
//
// The signal is STRUCTURAL, not an enum: "the stream ended and no content frame was ever
// released". That covers MALFORMED_FUNCTION_CALL, any future Gemini abort reason, and a
// stream that simply dies — with no reason vocabulary to keep in sync. The finish-reason
// enum is used only in the inverse: to NOT retry a legitimately-empty content-filter block.

import {
  NO_RETRY_EMPTY_FINISH, OPENAI_FINISH, RESPONSES_STATUS, RESPONSES_INCOMPLETE_REASON,
} from "../translator/schema/finishReasons.js";
import { CLAUDE_BLOCK, RESPONSES_ITEM } from "../translator/schema/blocks.js";
import { CLAUDE_EVENT, CLAUDE_DELTA, RESPONSES_EVENT, RESPONSES_EVENT_PREFIX } from "../translator/schema/streamEvents.js";
import { toOpenAIFinish } from "../translator/concerns/finishReason.js";
import { FORMATS } from "../translator/formats.js";
import { EMPTY_PEEK_DEADLINE_MS } from "../config/runtimeConfig.js";
import { parseSSELine } from "../utils/streamHelpers.js";
import { isNoticeOrQuotaResponse, isEchoedContextResponse } from "./responseNormalize.js";

// OpenAI chat content test. A chunk counts as content only if it carries
// assistant output the caller can consume:
//   * delta.content (non-empty string, or non-empty array of parts)
//   * delta.tool_calls (a real tool call)
// It deliberately does NOT count:
//   * delta.role — 9router emits {role:"assistant"} on the first frame regardless of
//     content; treating it as content would defeat the whole check (and A0's own retry,
//     which is gated on "no chunk received yet").
//   * reasoning_content / delta.reasoning — a think-then-abort produces reasoning only,
//     which A0 treats as an unusable-but-non-empty turn; it must still fall through.
export function deltaHasClientContent(delta) {
  if (!delta || typeof delta !== "object") return false;
  const c = delta.content;
  if (typeof c === "string" && c.length > 0) return true;
  if (Array.isArray(c) && c.length > 0) return true;
  if (Array.isArray(delta.tool_calls) && delta.tool_calls.length > 0) return true;
  // OpenAI "Responses" style / non-chat deltas occasionally use output_text
  if (typeof delta.output_text === "string" && delta.output_text.length > 0) return true;
  return false;
}

// The peek reads the CLIENT-format stream, which is OpenAI chat (/v1/chat/completions),
// Anthropic Messages (/v1/messages) or OpenAI Responses (/v1/responses). A format the peek
// cannot read never shows content: every combo member would be judged "empty" and called in
// turn, and the LAST one returned. Every format gets the same rule: answer text and tool calls
// are content; reasoning / thinking is not (as reasoning_content is not). Finish reasons are
// reported in the hub (OpenAI) vocabulary so isNoRetryFinish applies to every format.
const nonEmptyString = (s) => typeof s === "string" && s.length > 0;

// Anthropic Messages event.
function inspectClaudeEvent(obj) {
  let content = false, finishReason = null;
  if (obj.type === CLAUDE_EVENT.CONTENT_BLOCK_DELTA) {
    const d = obj.delta || {};
    if (d.type === CLAUDE_DELTA.TEXT && nonEmptyString(d.text)) content = true;
    if (d.type === CLAUDE_DELTA.INPUT_JSON && nonEmptyString(d.partial_json)) content = true;
  } else if (obj.type === CLAUDE_EVENT.CONTENT_BLOCK_START) {
    const b = obj.content_block || {};
    if (b.type === CLAUDE_BLOCK.TOOL_USE) content = true;
    if (b.type === CLAUDE_BLOCK.TEXT && nonEmptyString(b.text)) content = true;
  } else if (obj.type === CLAUDE_EVENT.MESSAGE_DELTA && obj.delta?.stop_reason) {
    // refusal → content_filter (the translator renders content_filter as refusal for Claude clients)
    finishReason = toOpenAIFinish(obj.delta.stop_reason, FORMATS.CLAUDE);
  }
  return { content, finishReason };
}

// OpenAI Responses event. Tool calls are function_call / custom_tool_call output items or
// their argument deltas. Terminal events: completed → stop; incomplete → content_filter
// (no-retry) or length by incomplete_details.reason; failed → "failed" (retryable).
const RESPONSES_TOOL_ITEMS = new Set([RESPONSES_ITEM.FUNCTION_CALL, RESPONSES_ITEM.CUSTOM_TOOL_CALL]);
const RESPONSES_INCOMPLETE_FINISH = {
  [RESPONSES_INCOMPLETE_REASON.CONTENT_FILTER]: OPENAI_FINISH.CONTENT_FILTER,
  [RESPONSES_INCOMPLETE_REASON.MAX_OUTPUT_TOKENS]: OPENAI_FINISH.LENGTH,
};
function inspectResponsesEvent(obj) {
  let content = false, finishReason = null;
  switch (obj.type) {
    case RESPONSES_EVENT.OUTPUT_TEXT_DELTA:
    case RESPONSES_EVENT.FUNCTION_CALL_ARGUMENTS_DELTA:
    case RESPONSES_EVENT.CUSTOM_TOOL_CALL_INPUT_DELTA:
      content = nonEmptyString(obj.delta);
      break;
    case RESPONSES_EVENT.OUTPUT_TEXT_DONE:
      content = nonEmptyString(obj.text);
      break;
    case RESPONSES_EVENT.OUTPUT_ITEM_ADDED:
    case RESPONSES_EVENT.OUTPUT_ITEM_DONE:
      content = RESPONSES_TOOL_ITEMS.has(obj.item?.type);
      break;
    case RESPONSES_EVENT.COMPLETED:
      finishReason = OPENAI_FINISH.STOP;
      break;
    case RESPONSES_EVENT.INCOMPLETE:
      finishReason = RESPONSES_INCOMPLETE_FINISH[obj.response?.incomplete_details?.reason] || RESPONSES_STATUS.INCOMPLETE;
      break;
    case RESPONSES_EVENT.FAILED:
      finishReason = RESPONSES_STATUS.FAILED;
      break;
  }
  return { content, finishReason };
}

// Inspect one complete client-format SSE line (parsed with the shared parseSSELine) and report
// whether it carries content and/or a finish reason. Non-data lines and "[DONE]" carry nothing.
export function inspectSSELine(line) {
  const parsed = parseSSELine(line.trimStart());
  if (!parsed || parsed.done) return { content: false, finishReason: null };
  if (typeof parsed.type === "string" && !Array.isArray(parsed.choices)) {
    return parsed.type.startsWith(RESPONSES_EVENT_PREFIX) ? inspectResponsesEvent(parsed) : inspectClaudeEvent(parsed);
  }
  let content = false, finishReason = null;
  for (const choice of parsed.choices || []) {
    if (deltaHasClientContent(choice.delta || choice.message || {})) content = true;
    if (choice.finish_reason) finishReason = choice.finish_reason;
  }
  return { content, finishReason };
}

// Scan the COMPLETE lines of a decoded SSE buffer and update the running decision.
// The trailing fragment (a line still being received) is not parsed — it is returned in
// `state.pending` for the caller to prepend to the next chunk. `sawContent` latches true.
// Delta text is accumulated into `state.text` (bounded) for notice/quota wall detection.
export function scanSSEBuffer(text, state = { sawContent: false, finishReason: null, text: "" }) {
  const lines = text.split("\n");
  state.pending = lines.pop();
  for (const line of lines) {
    const info = inspectSSELine(line);
    if (info.content) state.sawContent = true;
    if (info.finishReason) state.finishReason = info.finishReason;
    const deltaText = extractDeltaText(line);
    if (deltaText) state.text = (state.text + deltaText).slice(-NOTICE_SCAN_LIMIT);
  }
  return state;
}

// Combined decision: a notice/quota wall wins over content; otherwise the original
// content/empty rule applies.
const NOTICE_SCAN_LIMIT = 4000;

// Cheap pre-filter for "could this leading text still turn into a wall notice?". A wall almost
// always names itself in its first frames ("[Synap402 notice", "free allowance", "quota
// exceeded", "rate limit", "resets at", "not sent"). Text that carries none of these tokens is
// committed immediately, so an ordinary answer pays NO extra latency.
const NOTICE_HINTS = /synap|notice|allowance|quota|rate\s*limit|too\s*many\s*requests|insufficient|credit|balance|resets?\s*at|not\s+sent|upgrade|plan\b|exhaust|limit\s+(?:hit|reached)/i;

// Hold only while leading text could still complete an echoed harness compaction block
// (`/workspace: ... \n range: m...`) or an unclosed `<system-reminder>` block. Ordinary
// answers return false on the very first frame (or as soon as line 2 is normal prose).
function isSuspiciousEchoPrefix(text) {
  if (!text || text.length > 1200) return false;
  const trimmed = text.trimStart();
  if (!trimmed) return false;

  // Unclosed <system-reminder> at the head of the reply
  if (/^<(?:s(?:y(?:s(?:t(?:e(?:m(?:-(?:r(?:e(?:m(?:i(?:n(?:d(?:e(?:r)?)?)?)?)?)?)?)?)?)?)?)?)?)?)?$/i.test(trimmed)) {
    return true;
  }
  if (/^<system-reminder\b/i.test(trimmed) && !/<\/system-reminder>/i.test(trimmed)) {
    return true;
  }

  // Partial or complete line 1 of `/?workspace: ...` waiting for line 2 `range: m...`
  const nl = trimmed.indexOf("\n");
  if (nl === -1) {
    if (/^\/?(?:w(?:o(?:r(?:k(?:s(?:p(?:a(?:c(?:e)?)?)?)?)?)?)?)?)?$/i.test(trimmed)) return true;
    if (/^\/?\s*workspace\s*:/i.test(trimmed)) return true;
    if (/^\/?(?:r(?:a(?:n(?:g(?:e)?)?)?)?)?$/i.test(trimmed)) return true;
    if (/^\/?\s*range\s*:\s*m\d*/i.test(trimmed)) return true;
    return false;
  }
  const line1 = trimmed.slice(0, nl);
  const rest = trimmed.slice(nl + 1).trimStart();
  if (/^\/?\s*workspace\s*:/i.test(line1)) {
    if (!rest) return true;
    // Line 2 must be starting `/?range:...`; if line 2 is normal prose, release immediately
    if (/^\/?(?:r(?:a(?:n(?:g(?:e)?)?)?)?)?$/i.test(rest) || /^\/?\s*range\s*:/i.test(rest)) {
      // The echoed harness compaction header is `/workspace: … / range: m… / summary: …`
      // and may also carry a trailing <system-reminder> block. The previous
      // `!rest.includes("\n")` released the hold as soon as the range line's terminating
      // newline arrived — before the summary/reminder (or the [DONE]/EOF settle) let
      // isEchoedContextResponse classify the block. A multi-line SSE echo was then committed
      // as ordinary content, delivered/auto-continued instead of blocked, and its SSE failure
      // never reached the combo echo bench (JSON echo #1 + SSE echo #2 -> bench). The prefix is
      // highly specific and length-capped (the >1200 release at the top); the authoritative
      // echo check each read and the EOF decision settle it as echo, so keep holding.
      return true;
    }
    return false;
  }
  if (/^\/?\s*range\s*:\s*m\d+\s*[–—-]\s*m?\d*\b/i.test(line1)) {
    return rest.length < 120 && !/\bsummary\s*:/i.test(rest);
  }
  return false;
}

function decisionOutcome(state) {
  if (isNoticeOrQuotaResponse(state.text || "")) return "notice";
  if (isEchoedContextResponse(state.text || "")) return "echo";
  return contentOutcome(state);
}

// True when a finished, content-less stream should NOT be retried because the emptiness
// is legitimate and would recur on every candidate (safety / recitation / blocklist /
// prohibited-content). Everything else that finished empty is retryable.
export function isNoRetryFinish(finishReason) {
  if (!finishReason) return false;
  return NO_RETRY_EMPTY_FINISH.has(String(finishReason).toLowerCase());
}

// A turn that produced text and then a no-retry finish (content_filter) is a blocked turn,
// not an answer: report it as empty so the combo can move to another provider.
function contentOutcome(state) {
  return state.sawContent && !isNoRetryFinish(state.finishReason) ? "content" : "empty";
}

// Extract assistant text from an SSE line for notice detection. The peek reads the
// CLIENT-format stream, so it has to understand every format a client can speak: a wall
// is a plain text reply in OpenAI deltas, Claude content_block deltas or Responses
// output-text events alike.
function extractDeltaText(line) {
  try {
    const parsed = parseSSELine(line.trimStart());
    if (!parsed || parsed.done) return "";
    if (typeof parsed.type === "string") {
      // Claude Messages: {type:"content_block_delta", delta:{type:"text_delta", text}}
      if (typeof parsed.delta?.text === "string") return parsed.delta.text;
      // OpenAI Responses: {type:"response.output_text.delta", delta:"..."}
      if (typeof parsed.delta === "string") return parsed.delta;
      // Responses output_text.done carries the whole text in `text`.
      if (typeof parsed.text === "string") return parsed.text;
      return "";
    }
    let text = "";
    for (const choice of parsed.choices || []) {
      const d = choice.delta || choice.message || {};
      if (typeof d.content === "string") text += d.content;
      else if (Array.isArray(d.content)) {
        for (const part of d.content) if (part.type === "text" && typeof part.text === "string") text += part.text;
      }
    }
    return text;
  } catch {
    return "";
  }
}

// Peek a streaming Response body: read frames until the first content frame (→ "content"),
// the stream ends (→ "empty"), or the deadline elapses (→ "content", fail-open: never hold a
// possibly-valid slow stream). Returns the decision, the buffered head bytes, the live reader,
// and — if the deadline fired mid-read — the still-pending read() (`pendingRead`) so the caller
// can resume from it WITHOUT abandoning the chunk it will deliver.
export async function peekStreamForContent(body, { deadlineMs = EMPTY_PEEK_DEADLINE_MS, minNoticeChars = 0, noticeGraceMs = 800 } = {}) {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  const headChunks = [];
  const state = { sawContent: false, finishReason: null, text: "" };
  let textBuf = "";

  // Clamp: 0 / NaN / negative would otherwise disable the timeout and let a stalled-but-open
  // upstream hang the request forever in the hot path. There is no "disable" via this value.
  const validDeadline = Number.isFinite(deadlineMs) && deadlineMs > 0 ? deadlineMs : EMPTY_PEEK_DEADLINE_MS;
  let timer = null;
  const deadline = new Promise((resolve) => { timer = setTimeout(() => resolve("__deadline__"), validDeadline); });

  // Grace window: once leading text LOOKS like a wall, keep reading a little longer to see the
  // rest of the notice (a wall arrives as several frames). Bounded so a suspicious-looking real
  // answer is never held more than `noticeGraceMs`.
  const validGrace = Number.isFinite(noticeGraceMs) && noticeGraceMs > 0 ? noticeGraceMs : 0;
  let graceTimer = null;
  let grace = null;
  const startGrace = () => {
    if (grace || !validGrace) return;
    grace = new Promise((resolve) => { graceTimer = setTimeout(() => resolve("__grace__"), validGrace); });
  };
  const settle = (ret) => {
    if (timer) { clearTimeout(timer); timer = null; }
    if (graceTimer) { clearTimeout(graceTimer); graceTimer = null; }
    return ret;
  };

  let pendingRead = null;
  while (true) {
    if (!pendingRead) pendingRead = reader.read();
    let res;
    try {
      res = await Promise.race(grace ? [pendingRead, deadline, grace] : [pendingRead, deadline]);
    } catch (err) {
      // Upstream errored mid-peek. Body is locked to this reader; hand it back so the caller
      // can reconstruct (the replay will surface the same error). The failed read is consumed.
      pendingRead = null;
      return settle({ outcome: state.sawContent ? "content" : "empty", timedOut: false, head: headChunks, reader, pendingRead: null, finishReason: state.finishReason, error: err });
    }
    if (res === "__deadline__") {
      // Fail-open: commit whatever we have. Hand the STILL-PENDING read to the caller so its
      // chunk is replayed, not dropped (fixes the content-dropping deadline race).
      return settle({ outcome: "content", timedOut: true, head: headChunks, reader, pendingRead, finishReason: state.finishReason, text: state.text });
    }
    if (res === "__grace__") {
      // Suspicious-looking leading text that never resolved into a runnable notice: commit it
      // (fail-open) with the in-flight read handed back, same as the deadline path.
      return settle({ outcome: "content", timedOut: false, head: headChunks, reader, pendingRead, finishReason: state.finishReason, text: state.text });
    }
    const { done, value } = res;
    pendingRead = null;
    if (done) {
      if (textBuf) scanSSEBuffer(textBuf + "\n", state); // final line without a trailing newline
      return settle({ outcome: decisionOutcome(state), timedOut: false, head: headChunks, reader, pendingRead: null, finishReason: state.finishReason, text: state.text });
    }
    headChunks.push(value);
    textBuf += decoder.decode(value, { stream: true });
    scanSSEBuffer(textBuf, state);
    textBuf = state.pending; // only the not-yet-complete line carries over
    // A quota / allowance / entitlement wall is NOT real model output — treat it as its own
    // outcome so the combo fails over instead of delivering the notice as an answer.
    if (isNoticeOrQuotaResponse(state.text || "")) {
      return settle({ outcome: "notice", timedOut: false, head: headChunks, reader, pendingRead: null, finishReason: state.finishReason, text: state.text });
    }
    if (isEchoedContextResponse(state.text || "")) {
      return settle({ outcome: "echo", timedOut: false, head: headChunks, reader, pendingRead: null, finishReason: state.finishReason, text: state.text });
    }
    if (state.sawContent && state.finishReason) {
      return settle({ outcome: decisionOutcome(state), timedOut: false, head: headChunks, reader, pendingRead: null, finishReason: state.finishReason, text: state.text });
    }
    if (state.sawContent) {
      const text = state.text || "";
      // Ordinary answers name no quota vocabulary at all → commit on the first content frame,
      // exactly as before this wall check existed (no added time-to-first-byte).
      const suspiciousEcho = isSuspiciousEchoPrefix(text);
      const suspicious = NOTICE_HINTS.test(text) || suspiciousEcho;
      // A caller can also require a minimum amount of text before committing.
      const longEnough = !suspiciousEcho && minNoticeChars > 0 ? text.length >= minNoticeChars : false;
      if (!suspicious || longEnough) {
        return settle({ outcome: "content", timedOut: false, head: headChunks, reader, pendingRead: null, finishReason: state.finishReason, text });
      }
      // Looks like a wall so far: hold for the rest of the notice under the grace window.
      startGrace();
      continue;
    }
  }
}

// Rebuild a ReadableStream that replays the buffered head bytes, then the handed-off in-flight
// read (if the peek ended on a deadline), then whatever remains from the reader. Sequential —
// only ever one outstanding reader.read() at a time.
export function reconstructStream(head, reader, pendingRead = null) {
  let pending = pendingRead;
  return new ReadableStream({
    start(controller) {
      for (const chunk of head) controller.enqueue(chunk);
    },
    async pull(controller) {
      let result;
      if (pending) { result = await pending; pending = null; }
      else { result = await reader.read(); }
      const { done, value } = result;
      if (done) { controller.close(); return; }
      controller.enqueue(value);
    },
    cancel(reason) {
      try { reader.cancel(reason); } catch { /* already closed */ }
    },
  });
}
