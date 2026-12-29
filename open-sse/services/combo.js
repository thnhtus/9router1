/**
 * Shared combo (model combo) handling with fallback support
 */

import { checkFallbackError, formatRetryAfter } from "./accountFallback.js";
import { ERROR_KIND } from "../config/errorConfig.js";
import { unavailableResponse } from "../utils/error.js";
import { noticeTextFromBody, echoedContextFromBody, isEchoedContextResponse, stripSystemReminders, summarizeNotice, detectInternalEchoMarker, noticeResetMs } from "./responseNormalize.js";
import { getCapabilitiesForModel } from "../providers/capabilities.js";
import { getThinkingLevels } from "../providers/thinkingLevels.js";
import { resolveFallback, filterPoolForRole, isGroupingEnabled, computeFingerprint } from "../../src/lib/modelGroups.js";
import { parseModel } from "./model.js";
import { applyContextLimitPrecheck, learnPromptLimitFromError } from "./contextLimitPrecheck.js";
import { normalizeRequestForModel, registerShapeConstraint, parseMaxTokensCapFromError } from "./requestShape.js";
import { startComboTrace, recordComboThinking } from "./comboTrace.js";
import { extractTextContent } from "../translator/formats/gemini.js";
import { peekStreamForContent, reconstructStream, isNoRetryFinish } from "./emptyFailover.js";
import { isRetryableAbnormalFinish } from "../translator/schema/finishReasons.js"; // spec 044 additive
import { continueOnLength, continueJsonOnLength } from "./lengthContinuation.js";
import { SKIP_RESPONSE_CACHE, COMBO_THINKING_META } from "./responseCache.js";
import { wallResetMs, parseResetMs } from "./quota/wall.js";
import {
  getStickyComboModel,
  setStickyComboModel,
  clearStickyComboSession,
  orderModelsByChoice,
  SMART_WAIT_MS,
  SMART_SIGNAL,
  extractPromptState,
} from "./systemoneRouter.js";
import { makeKv } from "../../src/lib/db/helpers/kvStore.js";
import { getComboByName, getCombos, updateCombo } from "../../src/lib/db/repos/combosRepo.js";
import { thinkingMapForModel } from "../../src/lib/db/repos/comboThinking.js";
import { acquire, releaseOnBodyEnd } from "./modelSemaphore.js";
import { recordBreakerEvent } from "../../src/lib/jevLogs.js";
import { fireAgentAutomation } from "../../src/lib/agentRunner/automations.js";

const fairnessKv = makeKv("comboFairness");

const LATE = Symbol("late");

// Spec 035 FR-005: panel-scoped continuation bounds ride on the planner body as a symbol
// (never serialized upstream). Nested combos read it when wrapping the panel answer.
export const PANEL_CONTINUATION = Symbol("panelContinuation");

function continuationBounds(body) {
  const panel = body?.[PANEL_CONTINUATION];
  if (!panel || typeof panel !== "object") return {};
  const out = {};
  if (Number(panel.panelMaxHops) > 0) out.maxHops = Number(panel.panelMaxHops);
  if (Number(panel.maxAddedMs) > 0) out.maxAddedMs = Number(panel.maxAddedMs);
  if (typeof panel.onHops === "function") out.onHops = panel.onHops;
  return out;
}

// Continuation hops for this combo trace plus the planner/panel callback (if the body came
// from plan-execute). Fail-open: trace errors never break the stream.
function continuationOptions(body, trace, i) {
  const bounds = continuationBounds(body);
  const panelOnHops = bounds.onHops;
  if (!trace?.note && !panelOnHops) return bounds;
  return {
    ...bounds,
    onHops: (hops, reason) => {
      try { trace?.note?.(i, { continuationHops: hops, continuationReason: reason || null }); } catch { /* ignore */ }
      try { panelOnHops?.(hops, reason); } catch { /* ignore */ }
    },
  };
}

// Wait at most waitMs for Jev so routing never blocks the request on it.
// A late answer goes to onLate (to update the session sticky for the next turn).
// Quick task-level heuristic (L1-L4) from prompt text only; no Jev call.
// L1=greeting/trivial, L2=simple single-concern, L3=moderate, L4=high-stakes architecture.
function getTaskLevel(body) {
  // Classify the current turn only; earlier turns are joined with \n and would trip the multi-line rule.
  // ponytail: regex levels; swap for Jev's L1-L4 (src/sse/services/systemoneRouter.js) if misrouting shows up.
  const state = extractPromptState(body).split("[current] ").pop();
  if (!state) return 3; // safe default
  
  const lower = state.toLowerCase();
  const isTrivial = /^(hi|hello|hey|alo|chào|xin chào|ping|test|thanks|thank you|cảm ơn|ok|oke|copy|paste)[\s!.?]*$|^[\d\s+\-*/().=?]+$/i.test(state.trim());
  if (isTrivial && state.length < 60) return 1;
  
  // L4: multi-line, high-stakes keywords, or irreversible
  const hasMultiStep = (state.match(/\n\s*[-*\d]+\./g) || []).length >= 4;
  const isHighStakes = /(migrat|refactor whole|toàn bộ|kiến trúc|architecture|database schema|irrevocable|production drop|dọn sạch|schema|migration|deploy)/i.test(lower);
  if (hasMultiStep || isHighStakes) return 4;
  
  // L2: simple edit/fix or very short prompt
  const isSimpleEdit = /\b(typo|rename|add one line)\b|đổi tên|sửa chính tả/i.test(lower);
  if (isSimpleEdit && state.length <= 100) return 2;
  
  return 3; // L3: moderate feature or multi-step
}

// --- Spec 036: Difficulty level normalization helpers (pure) ---
const LEVELS = ["L1", "L2", "L3", "L4"];
const LEVEL_SOURCES = ["router", "fast-path", "heuristic"];
export const normalizeLevel = (v) => {
  if (typeof v === "string" && LEVELS.includes(v)) return v;
  const n = Number(v);
  if (Number.isInteger(n) && n >= 1 && n <= 4) return `L${n}`;
  return "L3"; // safe default
};
export const canonicalLevelSource = (v) => (LEVEL_SOURCES.includes(v) ? v : "heuristic");
// Re-export getTaskLevel for tests / callers
export { getTaskLevel };


// --- Per-member thinking (spec 047) ---
const MEMBER_THINKING_WRAPPED = Symbol("memberThinkingWrapped");
const THINKING_FIELDS_TO_CLEAR = [
  "thinking",
  "enable_thinking",
  "thinking_budget",
  "thinkingConfig",
  "output_config",
  "reasoning",
  "reasoning_effort",
];

function clearThinkingFields(body) {
  if (!body || typeof body !== "object") return body;
  const next = { ...body };
  for (const field of THINKING_FIELDS_TO_CLEAR) delete next[field];
  try {
    if (next.generationConfig && typeof next.generationConfig === "object" && !Array.isArray(next.generationConfig)) {
      if (Object.prototype.hasOwnProperty.call(next.generationConfig, "thinkingConfig")) {
        const gc = { ...next.generationConfig };
        delete gc.thinkingConfig;
        next.generationConfig = gc;
      }
    }
    if (next.request && typeof next.request === "object" && !Array.isArray(next.request)) {
      const gc = next.request.generationConfig;
      if (gc && typeof gc === "object" && Object.prototype.hasOwnProperty.call(gc, "thinkingConfig")) {
        const ngc = { ...gc };
        delete ngc.thinkingConfig;
        next.request = { ...next.request, generationConfig: ngc };
      }
    }
    if (next.params && typeof next.params === "object" && !Array.isArray(next.params)) {
      if ("reasoning_effort" in next.params || "thinking" in next.params) {
        const p = { ...next.params };
        delete p.reasoning_effort;
        delete p.thinking;
        next.params = p;
      }
    }
  } catch { /* fail-open */ }
  return next;
}

function applyPerMemberThinkingLevel(body, level) {
  const next = clearThinkingFields(body);
  next.reasoning_effort = level;
  return next;
}

// Wrap handleSingleModel once so every dispatched member gets its own per-member
// thinking config (set in combos.thinking[model]). Fail-open: any error leaves the
// body unchanged. Unsupported members are stripped silently (no 4xx, no penalty).
async function wrapHandleSingleModelForThinking(handleSingleModel, comboName, log) {
  if (!handleSingleModel || handleSingleModel[MEMBER_THINKING_WRAPPED]) return handleSingleModel;
  let thinkingMap = {};
  let comboThinkingRaw = null;
  if (comboName && typeof comboName === "string" && !comboName.includes("/")) {
    try {
      const combo = await getComboByName(comboName);
      comboThinkingRaw = combo?.thinking ?? null;
      if (combo?.thinking) thinkingMap = thinkingMapForModel(combo.models, combo.thinking);
    } catch { /* fail-open */ }
  }
  const wrapped = async function handleSingleModelWithMemberThinking(body, modelStr, ...rest) {
    let preparedBody = body;
    let decision = { level: null, source: "inherited" };
    try {
      const model = typeof modelStr === "string" ? modelStr : "";
      if (model && body && typeof body === "object") {
        let nested = null;
        if (!model.includes("/")) {
          try { nested = await getComboByName(model); } catch { nested = null; }
        }
        if (nested) {
          // Nested combo seat: apply outer slot level as request-level intent only;
          // inner combo members resolve their own per-member config.
          const seatLevel = thinkingMap[model] ?? null;
          if (seatLevel) {
            preparedBody = applyPerMemberThinkingLevel(body, seatLevel);
            decision = { level: seatLevel, source: "per-member" };
          }
        } else {
          const { provider, model: modelId } = parseModel(model);
          if (provider) {
            const levels = getThinkingLevels(provider, modelId);
            const caps = getCapabilitiesForModel(provider, modelId);
            const supported = Array.isArray(levels) && levels.length > 0 && caps?.reasoning !== false;
            if (!supported) {
              preparedBody = clearThinkingFields(body);
              decision = { level: null, source: "stripped" };
              console.debug(`Member ${model} has no thinking support; thinking stripped`);
            } else {
              const level = thinkingMap[model] ?? null;
              if (level) {
                preparedBody = applyPerMemberThinkingLevel(body, level);
                decision = { level, source: "per-member" };
              }
            }
          }
        }
      }
    } catch { /* fail-open */ }
    try { recordComboThinking({ ...decision, model: typeof modelStr === "string" ? modelStr : "" }); } catch { /* ignore */ }
    try {
      if (preparedBody && typeof preparedBody === "object") {
        preparedBody = { ...preparedBody };
        try {
          Object.defineProperty(preparedBody, COMBO_THINKING_META, {
            value: { thinking: comboThinkingRaw },
            enumerable: false,
            configurable: true,
            writable: true,
          });
        } catch { /* ignore */ }
      }
    } catch { /* ignore */ }
    return handleSingleModel(preparedBody, modelStr, ...rest);
  };
  wrapped[MEMBER_THINKING_WRAPPED] = true;
  return wrapped;
}

function raceSmartChoice(promise, onLate, waitMs = SMART_WAIT_MS) {
  let timer;
  const timeout = new Promise((res) => { timer = setTimeout(() => res(LATE), waitMs); });
  return Promise.race([promise, timeout]).then((r) => {
    clearTimeout(timer);
    if (r !== LATE) return r;
    promise.then(onLate, () => {});
    return null;
  }, (err) => { clearTimeout(timer); throw err; });
}

// Peek a 2xx combo response for real content. Returns null for non-SSE responses (leave
// them untouched). For SSE, returns { outcome: "content"|"empty"|"notice", finishReason, response }
// where `response` is a faithful replay of the original stream (head buffer + live reader).
// For outcome "notice" the text is the quota/allowance wall the provider answered with.
async function peekComboResponse(result) {
  // Defensive: some callers/tests hand back a minimal Response-like object without headers.
  const ct = (result.headers?.get?.("content-type") || "").toLowerCase();
  if (!result.body || !ct.includes("text/event-stream")) return null;
  const peeked = await peekStreamForContent(result.body);
  const response = new Response(reconstructStream(peeked.head, peeked.reader, peeked.pendingRead), {
    status: result.status,
    statusText: result.statusText,
    headers: result.headers,
  });
  return { outcome: peeked.outcome, finishReason: peeked.finishReason, timedOut: peeked.timedOut, response, text: peeked.text };
}

// Terminal frame per client SSE dialect, so a broken stream still ends the way the client
// parser expects instead of dangling at an arbitrary byte.
function terminalFrameFor(format) {
  if (format === "claude") {
    return 'event: message_delta\ndata: {"type":"message_delta","delta":{"stop_reason":"end_turn"}}\n\nevent: message_stop\ndata: {"type":"message_stop"}\n\n';
  }
  if (format === "responses") {
    return 'event: response.completed\ndata: {"type":"response.completed","response":{"status":"completed"}}\n\n';
  }
  return `data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: "stop" }] })}\n\ndata: [DONE]\n\n`;
}

/**
 * Opt-in mid-stream recovery (US4). Wrap a committed SSE body so an upstream drop (reader
 * throws) does not surface as a broken client connection:
 *  - midStreamRecovery ON and no tool_calls emitted yet -> close the wrapped stream cleanly;
 *    `continueOnLength` downstream sees an EOF-cut and continues the prose on the next combo
 *    member with its CONTINUE_INCOMPLETE_PROMPT.
 *  - midStreamRecovery OFF, or tool_calls were already emitted -> append the dialect's
 *    terminal frame so the client gets a clean end and no half-written tool JSON is spliced.
 * The `onBroken` callback records the health/trace failure for the model that broke.
 */
function wrapMidStreamRecovery(response, { enabled = false, onBroken = null } = {}) {
  if (!response?.body) return response;
  const ct = response.headers?.get?.("content-type") || "";
  if (!ct.includes("text/event-stream")) return response;
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  const encoder = new TextEncoder();
  let format = "openai";
  let sawToolCalls = false;
  let sawTerminal = false;
  let buf = "";

  const inspectLine = (rawLine) => {
    const line = rawLine.trim();
    if (!line.startsWith("data:")) return;
    const payload = line.slice(5).trim();
    if (payload === "[DONE]") { sawTerminal = true; return; }
    let obj;
    try { obj = JSON.parse(payload); } catch { return; }
    if (Array.isArray(obj.choices)) {
      format = "openai";
      const choice = obj.choices[0];
      if (choice?.finish_reason) sawTerminal = true;
      if (Array.isArray(choice?.delta?.tool_calls) && choice.delta.tool_calls.length) sawToolCalls = true;
      return;
    }
    if (typeof obj.type !== "string") return;
    if (obj.type.startsWith("response.")) {
      format = "responses";
      if (obj.type === "response.completed" || obj.type === "response.incomplete" || obj.type === "response.failed") sawTerminal = true;
      if (obj.item?.type === "function_call" || obj.item?.type === "custom_tool_call") sawToolCalls = true;
      return;
    }
    format = "claude";
    if (obj.type === "content_block_start" && obj.content_block?.type === "tool_use") sawToolCalls = true;
    if (obj.type === "message_stop" || (obj.type === "message_delta" && obj.delta?.stop_reason)) sawTerminal = true;
  };

  const stream = new ReadableStream({
    async pull(ctrl) {
      try {
        const { done, value } = await reader.read();
        if (done) { ctrl.close(); return; }
        ctrl.enqueue(value);
        buf += decoder.decode(value, { stream: true });
        const lines = buf.split("\n");
        buf = lines.pop() || "";
        for (const line of lines) inspectLine(line);
      } catch (err) {
        try { onBroken?.(err); } catch { /* ignore */ }
        // A tool call already on the wire cannot be resumed safely; end cleanly instead.
        if ((!enabled || sawToolCalls) && !sawTerminal) {
          try { ctrl.enqueue(encoder.encode(terminalFrameFor(format))); } catch { /* ignore */ }
        }
        try { ctrl.close(); } catch { /* ignore */ }
      }
    },
    cancel(reason) { return reader.cancel(reason).catch(() => {}); },
  });
  return new Response(stream, { status: response.status, statusText: response.statusText, headers: response.headers });
}

// Hard capabilities = input modalities; missing one drops request data (e.g. image
// stripped). Must be prioritized. Soft (e.g. search) only degrades a feature.
const HARD_CAPS = new Set(["vision", "pdf", "audioInput", "videoInput"]);

// Prefixes used when flattening tool turns into plain prose for panel models.
const TOOL_CALL_PREFIX = "[Called tools: ";
const TOOL_RESULT_PREFIX = "[Tool result: ";

// Flatten tool turns into prose so panel models keep the context but can't loop
// on tools: drop the request's tools, turn tool/function results into assistant
// text, and inline assistant tool_calls names instead of the structured field.
function flattenToolHistory(messages) {
  return messages
    .filter((msg) => msg)
    .map((msg) => {
      if (msg.role === "tool" || msg.role === "function") {
        return { role: "assistant", content: `${TOOL_RESULT_PREFIX}${extractTextContent(msg.content) || String(msg.content ?? "")}]` };
      }
      if (msg.role === "assistant" && Array.isArray(msg.tool_calls)) {
        const { tool_calls, ...rest } = msg;
        const names = tool_calls.map((c) => c?.function?.name || c?.name || "tool").join(", ");
        const base = extractTextContent(rest.content) || (typeof rest.content === "string" ? rest.content : "");
        return { ...rest, content: `${base}${base ? "\n" : ""}${TOOL_CALL_PREFIX}${names}]` };
      }
      if (Array.isArray(msg.content)) {
        const hasToolUse = msg.content.some((c) => c.type === "tool_use");
        const hasToolResult = msg.content.some((c) => c.type === "tool_result");
        if (hasToolUse || hasToolResult) {
          const textParts = [];
          const toolNames = [];
          const toolResults = [];
          for (const block of msg.content) {
            if (block.type === "text" && block.text) textParts.push(block.text);
            if (block.type === "tool_use") toolNames.push(block.name || "tool");
            if (block.type === "tool_result") toolResults.push(extractTextContent(block.content) || String(block.content ?? ""));
          }
          const { ...rest } = msg;
          let newContent = textParts.join("\n");
          if (toolNames.length > 0) {
            newContent = `${newContent}${newContent ? "\n" : ""}${TOOL_CALL_PREFIX}${toolNames.join(", ")}]`;
          }
          if (toolResults.length > 0) {
            newContent = `${newContent}${newContent ? "\n" : ""}${TOOL_RESULT_PREFIX}${toolResults.join("\n")}]`;
          }
          return { ...rest, content: newContent };
        }
      }
      return msg;
    });
}

// Reorder combo models by capability fit. Stable; never drops a model (fallback intact).
// Tier 0: satisfies all hard + all soft. Tier 1: all hard only. Tier 2: rest.
export function reorderByCapabilities(models, required) {
  if (!required || required.size === 0 || !Array.isArray(models) || models.length <= 1) return models;
  const hard = [...required].filter((c) => HARD_CAPS.has(c));
  const soft = [...required].filter((c) => !HARD_CAPS.has(c));

  const tierOf = (m) => {
    const slash = typeof m === "string" ? m.indexOf("/") : -1;
    const provider = slash > 0 ? m.slice(0, slash) : "";
    const model = slash > 0 ? m.slice(slash + 1) : m;
    const caps = getCapabilitiesForModel(provider, model);
    if (!hard.every((c) => caps[c] === true)) return 2;
    return soft.every((c) => caps[c] === true) ? 0 : 1;
  };

  // Stable sort by tier (Array.prototype.sort is stable in modern engines).
  return models
    .map((m, i) => ({ m, i, t: tierOf(m) }))
    .sort((a, b) => a.t - b.t || a.i - b.i)
    .map((x) => x.m);
}

/**
 * Track rotation state per combo (for round-robin strategy)
 * @type {Map<string, { index: number, consecutiveUseCount: number }>}
 */
const comboRotationState = new Map();

// Trailing run of items after the last assistant/model turn = the current user
// turn. It may span several messages (e.g. text + image split across blocks),
// so we return all of them. History media (older turns) must not pin the combo
// to a vision model — those get stripped + placeholdered downstream instead.
function trailingUserItems(arr) {
  if (!Array.isArray(arr) || arr.length === 0) return [];
  const isAssistant = (r) => r === "assistant" || r === "model";
  let i = arr.length - 1;
  while (i >= 0 && !isAssistant(arr[i]?.role)) i--;
  return arr.slice(i + 1);
}

// Detect which capabilities a request needs. Modalities (vision/pdf) are scanned
// only on the current user turn; "search" is request-wide (lives in tools).
// Returns a Set of: "vision" | "pdf" | "search".
export function detectRequiredCapabilities(body) {
  const required = new Set();
  if (!body || typeof body !== "object") return required;

  const addByMime = (mime) => {
    if (typeof mime !== "string") return;
    if (mime.startsWith("image/")) required.add("vision");
    else if (mime === "application/pdf") required.add("pdf");
    else if (mime.startsWith("audio/")) required.add("audioInput");
    else if (mime.startsWith("video/")) required.add("videoInput");
  };

  const scanBlock = (b) => {
    if (!b || typeof b !== "object") return;
    const t = b.type;
    if (t === "image_url" || t === "image" || t === "input_image") required.add("vision");
    if (t === "input_audio" || t === "audio_url" || t === "audio") required.add("audioInput");
    if (t === "input_video" || t === "video_url" || t === "video") required.add("videoInput");
    if (t === "file" || t === "document" || t === "input_file") {
      // Infer modality from embedded mime when available; fall back to pdf for generic files.
      let fmime = null;
      if (b.input_audio?.format) fmime = `audio/${b.input_audio.format}`;
      else if (b.file?.file_data) fmime = String(b.file.file_data).match(/^data:([^;,]+)/)?.[1];
      else if (b.source?.media_type) fmime = b.source.media_type;
      else if (b.source?.data) fmime = String(b.source.data).match(/^data:([^;,]+)/)?.[1];
      if (fmime) addByMime(fmime);
      else required.add("pdf");
    }
    // gemini parts: inlineData/fileData carry a mime
    addByMime(b.inlineData?.mimeType || b.fileData?.mimeType);
  };

  const scanContent = (content) => {
    if (Array.isArray(content)) for (const b of content) scanBlock(b);
  };

  const scanMessage = (m) => {
    if (!m || typeof m !== "object") return;

    // Ollama / Hermes images array (strings or objects)
    if (Array.isArray(m.images) && m.images.length > 0) {
      required.add("vision");
    }

    // Vercel AI SDK / Hermes attachments / experimental_attachments
    const attachments = m.experimental_attachments || m.attachments;
    if (Array.isArray(attachments)) {
      for (const att of attachments) {
        if (!att) continue;
        const mime = att.contentType || att.mediaType || (typeof att.url === "string" && att.url.match(/^data:([^;,]+)/)?.[1]);
        if (mime) addByMime(mime);
        else if (att.url || att.data) required.add("vision");
      }
    }

    // Direct message-level modality properties
    if (m.image_url || m.image) required.add("vision");
    if (m.audio_url || m.audio) required.add("audioInput");

    // Scan array content blocks
    scanContent(m.content);

    // Scan string content for embedded data URIs
    if (typeof m.content === "string") {
      if (m.content.includes("data:image/")) required.add("vision");
      else if (m.content.includes("data:audio/")) required.add("audioInput");
      else if (m.content.includes("data:application/pdf")) required.add("pdf");
    }
  };

  // Modalities: current user turn only (trailing user run across each known shape).
  for (const m of trailingUserItems(body.messages)) scanMessage(m);              // openai / claude / hermes / ollama
  for (const it of trailingUserItems(body.input)) scanContent(it.content);       // responses
  const contents = body.contents || body.request?.contents;                      // gemini / antigravity
  for (const c of trailingUserItems(contents)) scanContent(c.parts);

  // search: temporarily disabled in auto-switch (feature not wired yet).

  return required;
}

function normalizeStickyLimit(stickyLimit) {
  const parsed = Number.parseInt(stickyLimit, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 1;
}

export function shuffleModels(models) {
  const out = [...models];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

// Per-combo member fairness, persisted in DB (kv scope "comboFairness") so it survives
// restarts and is shared by instances. Every member is tracked: a member not tried for
// FAIR_STALE_TURNS turns is promoted, a member that failed within FAIR_ERR_TURNS turns
// is demoted to the end, the rest keep the incoming (shuffled + Jev-scored) order.
// ok/fail counters are kept as the combo's model evaluation record.
// ponytail: last-write-wins per combo; concurrent instances can lose a tick. Move to a
// row-per-member table with atomic UPDATE if exact counts across instances matter.
export const FAIR_STALE_TURNS = 3;
export const FAIR_ERR_TURNS = 5;
export const HEAD_STREAK_MAX = 3; // a model may lead the combo at most 3 turns in a row
const STREAK_SESSIONS_MAX = 200; // ponytail: oldest session streaks dropped past this
const comboFairness = new Map(); // comboName -> { seq, exploreSeq, streaks: { session -> { head, n } }, members: Map(model -> { lastSeq, errSeq, ok, fail }) }
const globalComboMembers = new Map(); // model -> MemberHealthState (shared across nested combos)

const newFairness = () => ({ seq: 0, exploreSeq: 0, streaks: {}, members: globalComboMembers });

/** Reload the combo's fairness state from DB (shared across instances); keeps memory on DB error. */
export async function hydrateComboFairness(comboName) {
  if (!comboName) return;
  try {
    const raw = await fairnessKv.get(comboName, null);
    if (!raw) return;
    const local = comboFairness.get(comboName);
    if (local && ((raw.seq || 0) <= local.seq || Object.keys(local.streaks || {}).length)) return; // our unsaved state is newer (incl. live streaks)
    // ponytail: streaks are per-process routing state and stay in memory — persisting them
    // polluted shared-DB consumers (tests, other sessions); fairness counts stay persisted.
    // Bench state IS persisted: a quota/credential hold must survive a restart, and a
    // shared combo should agree on which members are blocked. Expired windows are dropped.
    const now = Date.now();
    const members = Object.entries(raw.members || {}).map(([model, m]) => {
      const rest = { ...(m || {}) };
      if (!(rest.benchUntil > now)) { delete rest.benchUntil; delete rest.benchFails; }
      return [model, rest];
    });
    for (const [model, m] of members) globalComboMembers.set(model, m);
    comboFairness.set(comboName, { seq: raw.seq || 0, exploreSeq: raw.exploreSeq || 0, streaks: { ...(local?.streaks || {}) }, members: globalComboMembers });
  } catch { /* fail open: in-memory state */ }
}

function persistFairness(comboName, s) {
  // Bench windows are absolute timestamps; expired ones are ignored on hydrate.
  const members = Object.fromEntries([...s.members].map(([model, m]) => [model, { ...(m || {}) }]));
  fairnessKv.set(comboName, { seq: s.seq, exploreSeq: s.exploreSeq, members }).catch(() => {});
}

export function getComboFairness(comboName) {
  return comboFairness.get(comboName) || null;
}

/** Per-combo member health for the dashboard: { comboName: { model: { failStreak, removedAt, benchUntil } } }. */
export async function getComboHealthMap() {
  let persisted = {};
  try { persisted = await fairnessKv.getAll(); } catch { /* memory only */ }
  // Health of a deleted combo is dead weight (and hides a since-removed block in the UI).
  let live = null;
  try { live = new Set((await getCombos()).map((c) => c.name)); } catch { /* keep every entry */ }
  const out = {};
  const now = Date.now();
  for (const name of new Set([...Object.keys(persisted), ...comboFairness.keys()])) {
    if (live && !live.has(name)) continue;
    const members = { ...(persisted[name]?.members || {}), ...Object.fromEntries(comboFairness.get(name)?.members || []) };
    const health = {};
    for (const [model, m] of Object.entries(members)) {
      const benched = (m?.benchUntil || 0) > now;
      if (!m?.failStreak && !m?.removedAt && !m?.lastError && !benched && !m?.deprecated) continue;
      health[model] = {
        failStreak: m.failStreak || 0,
        removedAt: m.removedAt || null,
        removedKind: m.lastDeadKind || null,
        lastError: m.lastError || null,
        lastErrorAt: m.lastErrorAt || null,
        kind: m.lastFailKind || null,
        deprecated: Boolean(m.deprecated),
        blocked: benched,
        benchUntil: m.benchUntil || null,
        benchRemainingMs: benched ? m.benchUntil - now : 0,
      };
    }
    if (Object.keys(health).length) out[name] = health;
  }
  return out;
}

function fairnessState(comboName) {
  let s = comboFairness.get(comboName);
  if (!s) comboFairness.set(comboName, (s = newFairness()));
  return s;
}

/** Drop every trace of a combo's member health (in-memory + persisted). Used when the combo is deleted. */
export async function purgeComboHealth(comboName) {
  if (!comboName) return;
  comboFairness.delete(comboName);
  try { await fairnessKv.remove(comboName); } catch { /* memory only */ }
}

/** Reset ALL combo member health state (global shared-by-model + per-combo). Test-only. */
export function __resetGlobalComboMemberState() {
  globalComboMembers.clear();
  comboFairness.clear();
}

// A member that fails COMBO_DROP_FAILS routings in a row is removed from the combo (DB).
// Request-scoped rejections (400 validation/context) don't count: the model is reachable.
export const COMBO_DROP_FAILS = 5;

// Local bench window per failure kind. Auto-drop only covers "model gone" (404); every other
// failure is recoverable, so instead of dropping the member we send it to the back of the
// order for a while. This is the Jev-independent backup: even with the router paused the
// combo stops paying the first attempt of every turn to a member that just failed.
// Dead members (kind=model) are NOT benched: they must keep failing so the existing
// count-to-COMBO_DROP_FAILS removal still triggers and the dashboard can show the drop.
export const COMBO_BENCH_MS = {
  // Faults where re-trying the same member is wasted work but the model itself is likely
  // fine soon. MODEL is handled by the drop counter. QUOTA/CREDENTIAL hold for minutes so
  // a locked member stops leading even when Jev is paused and accountFallback has already
  // cooled the account (it would keep failing fast as the first attempt every turn).
  [ERROR_KIND.TRANSIENT]: 15 * 1000,
  [ERROR_KIND.NETWORK]: 15 * 1000,
  [ERROR_KIND.QUOTA]: 5 * 60 * 1000,
  [ERROR_KIND.CREDENTIAL]: 10 * 60 * 1000,
};
export const COMBO_BENCH_DEPRECATED_MS = 24 * 60 * 60 * 1000;
export const COMBO_BENCH_DEFAULT_MS = 30 * 1000;
// Ceiling for exponential bench growth: a member that keeps failing never holds a longer
// window than an hour, so a recovered member is reconsidered at least once an hour.
export const COMBO_BENCH_MAX_MS = 60 * 60 * 1000;
// One recoverable failure is normal traffic; only a repeat means the member is unhealthy.
export const COMBO_BENCH_MIN_FAILS = 2;

/** Bench window for a failure kind; 0 = never bench (request-scoped faults are not the member's). */
export function benchMsFor(errKind) {
  const ms = COMBO_BENCH_MS[errKind];
  return ms === undefined ? 0 : ms;
}

/**
 * Exponential bench window for the n-th consecutive temporary failure:
 * base(kind) doubled per repeat, capped at COMBO_BENCH_MAX_MS. A credential/quota
 * outage usually outlives one fixed window, so a repeat must hold longer, not the same.
 * Unknown kinds fall back to the default window.
 */
export function nextBenchMs(benchFails, errKind) {
  const base = benchMsFor(errKind) || COMBO_BENCH_DEFAULT_MS;
  const n = Math.max(1, Number(benchFails) || 1);
  return Math.min(base * 2 ** (n - 1), COMBO_BENCH_MAX_MS);
}

/**
 * Record a member result. `dead` = the model itself is gone (counts toward removal).
 * A recoverable failure (`failed`, not `dead`) with a known kind benches the member for a
 * kind-specific window once it repeats (COMBO_BENCH_MIN_FAILS), so ordering demotes it
 * without Jev having to notice. One blip must not skip a member: a single 5xx is normal.
 */
export function markComboMember(comboName, model, failed = false, dead = failed, dropFails = COMBO_DROP_FAILS, errKind = null, errText = null, { deprecated = false, resetAtMs = null } = {}) {
  const s = fairnessState(comboName);
  const m = s.members.get(model) || {};
  m.lastSeq = s.seq;
  if (failed) { m.errSeq = s.seq; m.fail = (m.fail || 0) + 1; if (errKind) m.lastFailKind = errKind; }
  // A success is evidence, not proof: decrement the removal counter instead of resetting it,
  // so a member that mostly fails (6353 fails / 131 ok) cannot clear its streak with one answer.
  else { delete m.errSeq; delete m.removedAt; delete m.lastDeadKind; delete m.lastFailKind; delete m.deprecated; m.ok = (m.ok || 0) + 1; m.failStreak = Math.max(0, (m.failStreak || 0) - 1); delete m.lastError; delete m.lastErrorAt; delete m.benchUntil; m.benchFails = 0; m.lastSuccessAt = new Date().toISOString(); }
  if (errText) {
    m.lastError = String(errText).slice(0, 500);
    m.lastErrorAt = new Date().toISOString();
  }
  if (failed && !dead) {
    const prevBenchUntil = m.benchUntil || 0;
    m.benchFails = (m.benchFails || 0) + 1;
    // Exponential: each repeat doubles the window (capped), so an ongoing quota/credential
    // outage stops leading instead of returning every fixed window.
    const benchMs = m.benchFails >= COMBO_BENCH_MIN_FAILS ? nextBenchMs(m.benchFails, errKind) : 0;
    if (benchMs > 0) {
      const now = Date.now();
      let benchUntil = now + benchMs;
      if (errKind === ERROR_KIND.QUOTA && resetAtMs && resetAtMs > benchUntil) benchUntil = resetAtMs;
      m.benchUntil = benchUntil;
      if (prevBenchUntil <= now) {
        const kindTag = errKind ? ` (${errKind})` : "";
        recordBreakerEvent({ kind: "bench", failStreak: m.benchFails, reason: `${comboName}: ${model}${kindTag}`, until: m.benchUntil }).catch(() => {});
      }
    }
  }
  if (dead) {
    m.failStreak = (m.failStreak || 0) + 1;
    if (errKind) m.lastDeadKind = errKind;
    if (deprecated) {
      m.deprecated = true;
      const prevBenchUntil = m.benchUntil || 0;
      const now = Date.now();
      m.benchUntil = now + COMBO_BENCH_DEPRECATED_MS;
      m.benchFails = Math.max(m.benchFails || 0, COMBO_BENCH_MIN_FAILS);
      if (dropFails <= 0 && prevBenchUntil <= now) {
        recordBreakerEvent({ kind: "bench", failStreak: m.failStreak, reason: `${comboName}: ${model} (deprecated)`, until: m.benchUntil }).catch(() => {});
      }
    }
  }
  s.members.set(model, m);
  persistFairness(comboName, s);
  const effectiveDropFails = dropFails > 0 ? (deprecated ? 1 : dropFails) : 0;
  return effectiveDropFails > 0 && m.failStreak >= effectiveDropFails ? dropComboMember(comboName, model, m) : null;
}

/** Members currently benched (recently failed), with the remaining window in ms. */
/** Whether a member is currently benched. */
export function isMemberBenched(comboName, model, now = Date.now()) {
  const s = comboFairness.get(comboName);
  if (!s) return false;
  return (s.members.get(model)?.benchUntil || 0) > now;
}

export function getComboBench(comboName, now = Date.now()) {
  const s = comboFairness.get(comboName);
  const out = {};
  if (!s) return out;
  for (const [model, m] of s.members) if ((m?.benchUntil || 0) > now) out[model] = m.benchUntil - now;
  return out;
}

/**
 * Jev-independent ordering: benched members go last (never removed, so they still serve
 * when every healthy member fails). Healthy members keep the incoming order; `keepHead`
 * (forced lane / session sticky) stays first.
 */
export function benchOrdered(models, comboName, keepHead = null, now = Date.now(), skipBenched = false) {
  // Spec 034 FR-002/FR-003: latency-critical turns may drop benched members from the first
  // pass, but only while at least one healthy member remains — otherwise benched members are
  // still the fallback (never produce an empty order).
  const s = comboFairness.get(comboName);
  if (!Array.isArray(models) || models.length <= 1 || !s) return models;
  const hard = keepHead && models.includes(keepHead) ? keepHead : null;
  const ok = [];
  const benched = [];
  for (const m of models) {
    if (m === hard) continue;
    if ((s.members.get(m)?.benchUntil || 0) > now) benched.push(m);
    else ok.push(m);
  }
  if (!benched.length) return models;
  if (skipBenched && ok.length) return [...(hard ? [hard] : []), ...ok];
  return [...(hard ? [hard] : []), ...ok, ...benched];
}

/**
 * Short-lived member-health view used by ordering, probing, and the dashboard
 * (spec 034 FR-007). Reads the in-memory fairness cache, which is hydrated from the
 * persisted fairness KV on first use in a combo turn — no extra storage or timers.
 * Always returns a plain object so callers can fail open.
 */
export function getComboMemberHealth(comboName, model, now = Date.now()) {
  try {
    const m = comboFairness.get(comboName)?.members?.get(model);
    if (!m) return { known: false, benched: false, failStreak: 0, lastSuccessAt: null, lastErrorAt: null, kind: null };
    return {
      known: true,
      benched: (m.benchUntil || 0) > now,
      benchUntil: m.benchUntil || null,
      failStreak: m.failStreak || 0,
      lastSuccessAt: m.lastSuccessAt || null,
      lastErrorAt: m.lastErrorAt || null,
      kind: m.lastFailKind || null,
    };
  } catch {
    return { known: false, benched: false, failStreak: 0, lastSuccessAt: null, lastErrorAt: null, kind: null };
  }
}

// Serialize drops per combo: read-modify-write of combo.models must not interleave
// (two concurrent drops would otherwise overwrite each other). ponytail: in-process only;
// multi-instance shared DB needs a DB-level conditional update.
const dropLocks = new Map();
function dropComboMember(comboName, model, m) {
  const run = (dropLocks.get(comboName) || Promise.resolve()).then(() => doDrop(comboName, model, m));
  const tail = run.catch(() => {});
  dropLocks.set(comboName, tail);
  tail.then(() => { if (dropLocks.get(comboName) === tail) dropLocks.delete(comboName); });
  return run;
}

// Never drops the last member (an empty combo would fail every request), and never
// drops a member that is itself a combo/alias (no provider prefix) — e.g. "auto" routes
// to council/brain/worker, whose failures belong to their own members, not to "auto".
async function doDrop(comboName, model, m) {
  try {
    if (!model.includes("/") && await getComboByName(model)) return false; // nested combo
    const combo = await getComboByName(comboName);
    if (!combo?.models?.includes(model) || combo.models.length <= 1) {
      if (m.deprecated) {
        recordBreakerEvent({ kind: "bench", failStreak: m.failStreak, reason: `${comboName}: ${model} (deprecated)`, until: m.benchUntil || null }).catch(() => {});
      }
      return false; // pool/adapter model or last one
    }
    await updateCombo(combo.id, { models: combo.models.filter((x) => x !== model) });
    const streak = m.failStreak;
    const kindTag = m.deprecated ? " (deprecated)" : (m.lastDeadKind ? ` (${m.lastDeadKind})` : "");
    m.removedAt = new Date().toISOString();
    m.failStreak = 0;
    delete m.benchUntil;
    delete m.benchFails;
    persistFairness(comboName, fairnessState(comboName));
    console.warn(`[COMBO] removed ${model} from "${comboName}" after ${streak} failed routings in a row${kindTag}`);
    recordBreakerEvent({ kind: "drop", failStreak: streak, reason: `${comboName}: ${model}${kindTag}` }).catch(() => {});
    // Spec 042: combo-fail automation is fired once on final combo failure (after fallback),
    // not on each member drop. See handleComboChat final-failure path.
    return true;
  } catch { return false; }
}

/** Clear fail streak / removed mark for members put back into a combo (restore or edit). */
export async function clearComboMemberHealth(comboName, models = []) {
  if (!comboName || !models.length) return;
  await hydrateComboFairness(comboName);
  const s = comboFairness.get(comboName);
  if (!s) return;
  let changed = false;
  for (const model of models) {
    const m = s.members.get(model);
    if (m && (m.failStreak || m.removedAt || m.lastDeadKind || m.benchUntil || m.benchFails || m.deprecated)) { m.failStreak = 0; delete m.removedAt; delete m.lastDeadKind; delete m.benchUntil; delete m.benchFails; delete m.deprecated; changed = true; }
  }
  if (changed) persistFairness(comboName, s);
}

/**
 * Advance the combo's turn and reorder: stale first, recent errors last.
 * `keepHead` (forced/sticky) always stays first.
 * `softHead` (per-turn Jev pick) stays first unless it failed recently (then demoted) or
 * this is an exploration turn: at most one turn per FAIR_STALE_TURNS lets stale members
 * run ahead of it, so Jev is overridden rarely and predictably.
 */
export function fairnessOrdered(models, comboName, keepHead = null, softHead = null) {
  const s = fairnessState(comboName);
  s.seq += 1;
  const hard = keepHead && models.includes(keepHead) ? keepHead : null;
  const soft = !hard && softHead && models.includes(softHead) ? softHead : null;
  const stale = [], ok = [], err = [];
  let softFailed = false;
  const now = Date.now();
  for (const m of models) {
    if (m === hard) continue;
    const st = s.members.get(m);
    const failed = (st?.benchUntil || 0) > now || (st?.errSeq != null && s.seq - st.errSeq <= FAIR_ERR_TURNS);
    if (m === soft) { softFailed = failed; if (failed) err.push(m); continue; }
    if (failed) err.push(m);
    else if (!st || s.seq - st.lastSeq > FAIR_STALE_TURNS) stale.push(m);
    else ok.push(m);
  }
  let head = hard ? [hard] : [];
  if (soft && !softFailed) {
    if (stale.length && s.seq - (s.exploreSeq || 0) > FAIR_STALE_TURNS) {
      s.exploreSeq = s.seq;
      stale.push(soft); // explore: stale members first, Jev pick right after them
    } else head = [soft];
  }
  persistFairness(comboName, s);
  return [...head, ...stale, ...ok, ...err];
}

/**
 * Move members that failed recently to the back of the order immediately (first failure,
 * all combo strategies). A member stays at the back until it answers successfully again
 * (markComboMember success clears errSeq). `keepHead` (forced lane pin) is never moved.
 */
export function demoteFailedToBack(models, comboName, keepHead = null, now = Date.now()) {
  if (!Array.isArray(models) || models.length <= 1) return models;
  const s = comboFairness.get(comboName);
  if (!s) return models;
  const hard = keepHead && models.includes(keepHead) ? keepHead : null;
  const ok = [], failed = [];
  for (const m of models) {
    if (m === hard) continue;
    const st = s.members.get(m);
    const recentlyFailed = Boolean(st) && (
      (st.benchUntil || 0) > now ||
      (st.errSeq != null && s.seq - st.errSeq <= FAIR_ERR_TURNS)
    );
    if (recentlyFailed) failed.push(m);
    else ok.push(m);
  }
  if (!failed.length) return models;
  return [...(hard ? [hard] : []), ...ok, ...failed];
}

/**
 * Cap how many turns in a row one model answers (per session, or per combo without one):
 * once the last answerer has HEAD_STREAK_MAX consecutive answers, reshuffle the whole order
 * and send that model to the end. Returns the order unchanged otherwise.
 */
export function capHeadStreak(models, comboName, sessionId = null) {
  const st = fairnessState(comboName).streaks[sessionId || "_"];
  if (models.length < 2 || !st || st.n < HEAD_STREAK_MAX || !models.includes(st.head)) return models;
  return [...shuffleModels(models.filter((m) => m !== st.head)), st.head];
}

/** Count a successful answer toward the model's consecutive-answer streak. */
export function recordComboAnswer(comboName, sessionId, model) {
  const s = fairnessState(comboName);
  const key = sessionId || "_";
  const st = s.streaks[key];
  delete s.streaks[key]; // re-insert so key order = recency
  s.streaks[key] = { head: model, n: st?.head === model ? st.n + 1 : 1 };
  const keys = Object.keys(s.streaks);
  for (let i = 0; i < keys.length - STREAK_SESSIONS_MAX; i++) delete s.streaks[keys[i]];
  persistFairness(comboName, s);
}

function rotateModelsFromIndex(models, currentIndex) {
  const rotatedModels = [...models];
  for (let i = 0; i < currentIndex; i++) {
    const moved = rotatedModels.shift();
    rotatedModels.push(moved);
  }
  return rotatedModels;
}

/**
 * Get rotated model list based on strategy
 * @param {string[]} models - Array of model strings
 * @param {string} comboName - Name of the combo
 * @param {string} strategy - "fallback" or "round-robin"
 * @param {number|string} [stickyLimit=1] - Requests per combo model before switching
 * @returns {string[]} Rotated models array
 */
export function getRotatedModels(models, comboName, strategy, stickyLimit = 1) {
  if (!models || models.length <= 1 || strategy !== "round-robin") {
    return models;
  }

  const rotationKey = comboName || "__default__";
  const normalizedStickyLimit = normalizeStickyLimit(stickyLimit);
  const existingState = comboRotationState.get(rotationKey);
  const state = typeof existingState === "number"
    ? { index: existingState, consecutiveUseCount: 0 }
    : (existingState || { index: 0, consecutiveUseCount: 0 });

  const currentIndex = state.index % models.length;
  const rotatedModels = rotateModelsFromIndex(models, currentIndex);
  const nextUseCount = state.consecutiveUseCount + 1;

  if (nextUseCount >= normalizedStickyLimit) {
    comboRotationState.set(rotationKey, {
      index: (currentIndex + 1) % models.length,
      consecutiveUseCount: 0,
    });
  } else {
    comboRotationState.set(rotationKey, {
      index: currentIndex,
      consecutiveUseCount: nextUseCount,
    });
  }

  return rotatedModels;
}

/**
 * Reset in-memory rotation state when combo/settings change
 * @param {string} [comboName] - Combo name to reset; omit to clear all
 */
export function resetComboRotation(comboName) {
  if (comboName) {
    comboRotationState.delete(comboName);
    clearStickyComboSession(comboName);
  } else {
    comboRotationState.clear();
    clearStickyComboSession();
  }
}

/**
 * Get combo models from combos data
 * @param {string} modelStr - Model string to check
 * @param {Array|Object} combosData - Array of combos or object with combos
 * @returns {string[]|null} Array of models or null if not a combo
 */
export function getComboModelsFromData(modelStr, combosData) {
  // Don't check if it's in provider/model format
  if (modelStr.includes("/")) return null;
  
  // Handle both array and object formats
  const combos = Array.isArray(combosData) ? combosData : (combosData?.combos || []);
  
  const combo = combos.find(c => c.name === modelStr);
  if (combo && combo.models && combo.models.length > 0) {
    return combo.models;
  }
  return null;
}

/**
 * Detect whether a 2xx JSON response contains zero usable content
 * (e.g. empty assistant message with in_progress/incomplete)
 * so combo fallback can continue to the next model.
 */
export function isZeroContentResponse(data) {
  if (!data || typeof data !== "object") return false;

  // OpenAI chat format
  if (Array.isArray(data.choices)) {
    if (data.choices.length === 0) return true;
    const choice = data.choices[0];
    if (!choice) return true;

    const msg = choice.message || choice.delta;
    const content = msg?.content;
    const hasContent = typeof content === "string" ? content.trim().length > 0 : (Array.isArray(content) && content.length > 0);
    const hasToolCalls = (Array.isArray(msg?.tool_calls) && msg.tool_calls.length > 0) || Boolean(msg?.function_call);
    const hasReasoning = typeof msg?.reasoning_content === "string" ? msg.reasoning_content.trim().length > 0 : false;

    const finish = choice.finish_reason;
    const isNormalFinish = finish === "stop" || finish === "length" || finish === "tool_calls" || finish === "function_call";

    if (!hasContent && !hasToolCalls && !hasReasoning && (!isNormalFinish || finish === "in_progress" || finish === "incomplete")) {
      return true;
    }
  }

  // Anthropic messages format
  if (Array.isArray(data.content)) {
    const hasContent = data.content.some((c) => (c.type === "text" && c.text?.trim().length > 0) || c.type === "tool_use");
    const stopReason = data.stop_reason;
    if (!hasContent && (!stopReason || stopReason === "in_progress" || stopReason === "incomplete")) {
      return true;
    }
  }

  return false;
}

/**
 * Handle combo chat with fallback
 * @param {Object} options
 * @param {Object} options.body - Request body
 * @param {string[]} options.models - Array of model strings to try
 * @param {Function} options.handleSingleModel - Function to handle single model: (body, modelStr) => Promise<Response>
 * @param {Object} options.log - Logger object
 * @param {string} [options.comboName] - Name of the combo (for round-robin tracking)
 * @param {string} [options.comboStrategy] - Strategy: "fallback", "round-robin", or "smart"
 * @param {number|string} [options.comboStickyLimit=1] - Requests per combo model before switching
 * @param {number} [options.maxConcurrency=0] - Round-robin only: max in-flight requests per member (0 = unlimited)
 * @param {boolean} [options.autoSwitch=true] - Capability auto-switching
 * @param {string|null} [options.sessionId=null] - Client session identifier for prompt cache retention
 * @param {string} [options.smartPolicy="smart"] - Policy: "smart" (adaptive ≥80%), "strict" (lock 1st model), "per-turn", or "custom"
 * @param {boolean} [options.sessionSticky=true] - Keep chosen model across session requests to retain prompt cache
 * @param {number} [options.confidenceThreshold=0.7] - Minimum (tier-grouped) confidence required for model switch (0-1)
 * @param {number} [options.smartWaitMs=SMART_WAIT_MS] - Max wait for the router before using sticky/default order
 * @param {Function|null} [options.resolveSmartChoice=null] - Smart router resolver callback: (body, models) => Promise<{ choice, probabilities, confidence } | null>
 * @returns {Promise<Response>}
 */
// Spec 037 (T15/T16): after a combo member fails, try to inject the nearest
// equivalent peer (same groupKey first, then similar-group, then any-available)
// before the loop advances to the next model. Fail-open: never throws and
// never changes ordering unless a fallback model is found that has not been
// tried yet and is not already queued after index i.
async function injectGroupFallback(i, failedModel, models, trace, log) {
  try {
    if (!(await isGroupingEnabled())) return null;
    if (i >= (models ? models.length - 1 : -1)) return null;
    // Single owner of the groupFallback trace note: resolveFallback is called
    // with trace=null so it never records its own note; the note below is the
    // only one (and only when trace.note is available).
    const fallbackModel = await resolveFallback(models, failedModel, null);
    if (!fallbackModel) return null;

    const nextIdx = i + 1;
    // resolveFallback only returns members of `models`; locate the peer in the
    // current rotation. -1 means it was resolved from outside the queue
    // (future external/smart-pool candidate).
    const peerIdx = models.indexOf(fallbackModel);

    // Peer already tried at/before i: never reuse it.
    if (peerIdx !== -1 && peerIdx <= i) return null;
    // Equivalent peer is already the natural next member: order is optimal,
    // let normal failover proceed without mutation.
    if (peerIdx === nextIdx) return null;

    if (peerIdx > nextIdx) {
      // Peer is queued later in the same rotation (the common in-combo case,
      // e.g. [A, C, B] where B shares A's group). Promote it to the front of
      // the remaining queue by SWAPPING with the immediate next member. This
      // keeps array length, drops/duplicates nothing and leaves every model
      // queued exactly once; the displaced member moves to the peer's old slot.
      const displaced = models[nextIdx];
      models[nextIdx] = fallbackModel;
      models[peerIdx] = displaced;
    } else {
      // peerIdx === -1: inject an external peer into the next slot (defensive;
      // resolveFallback currently only returns in-list peers).
      if (models.slice(nextIdx).includes(fallbackModel)) return null;
      models[nextIdx] = fallbackModel;
    }

    const failedFp = computeFingerprint(failedModel);
    const toFp = computeFingerprint(fallbackModel);
    const reason = failedFp && toFp && failedFp.groupKey === toFp.groupKey ? "same-group" : "similar-group";
    // Single owner of the groupFallback trace note (resolveFallback got null trace).
    if (typeof trace?.note === "function") {
      trace.note(i, { groupFallback: { from: failedModel, to: fallbackModel, reason } });
    }
    log?.info?.("COMBO", `group-fallback: promoted ${fallbackModel} after ${failedModel} (reason: ${reason})`);
    return fallbackModel;
  } catch {
    return null; // fail-open
  }
}

export async function handleComboChat({
  body,
  models,
  handleSingleModel,
  log,
  comboName,
  comboStrategy,
  comboStickyLimit = 1,
  autoSwitch = true,
  sessionId = null,
  smartPolicy = "smart",
  sessionSticky = true,
  confidenceThreshold = 0.7,
  resolveSmartChoice = null,
  smartWaitMs = SMART_WAIT_MS,
  oneTurn = null,
  fallbackPool = [],
  forceModel = null,
  shuffle = false,
  maxConcurrency = 0,
  dropFails = COMBO_DROP_FAILS, // 0 = never auto-remove
  signal = null,             // client AbortSignal: stop the loop without failover/penalty
  attemptTimeoutMs = 0,      // per-attempt timeout (0 = disabled)
  hedgeDelayMs = 0,          // speculative parallel attempt delay (0 = disabled)
  midStreamRecovery = false, // opt-in: continue a dropped prose stream on a backup model
  skipBenched = false,       // spec 034: skip benched members on the first pass when healthy ones exist
  maxInFlight = 2,           // spec 034: max concurrent member attempts (leader + hedges)
  probeThreshold = 0,        // spec 034: combo size at which bounded parallel probing starts (0 = off)
  probeMaxParallel = 0,      // spec 034: max concurrent probe attempts
}) {
  handleSingleModel = await wrapHandleSingleModelForThinking(handleSingleModel, comboName, log);
  // Round-robin spreads load, so cap in-flight requests per member; a full member throws
  // SEMAPHORE_BUSY into the catch below and the loop cascades to the next model.
  if (comboStrategy === "round-robin" && maxConcurrency > 0) {
    const inner = handleSingleModel;
    handleSingleModel = async (b, m, ...rest) => {
      // ponytail: fail fast (no queue) so a full member cascades at once; if every member
      // is full the combo returns busy. Add a short wait on the last member if that bites.
      const release = await acquire(m, { max: maxConcurrency, maxQueue: 0 });
      try {
        const res = await inner(b, m, ...rest);
        if (res?.ok) return releaseOnBodyEnd(res, release);
        release();
        return res;
      } catch (e) { release(); throw e; }
    };
  }
  // Shuffle first so equal-ranked members (and the no-answer fallback) vary per turn.
  const fair = shuffle && (comboStrategy === "smart" || comboStrategy === "fallback");
  // Drop tracking counts failures for every real combo (ignore missing name or solo model/provider).
  const health = Boolean(comboName && !comboName.includes("/"));
  if (fair) models = shuffleModels(models);
  let rotatedModels = models;
  let activeStickyModel = null;
  let jevPick = null; // per-turn Jev choice: soft head for fairness

  if (comboStrategy === "smart") {
    // One-turn escalation targets (e.g. team/council): only run when Jev picks them, never
    // become the session sticky (keeps the warm cache), never used as plain fallbacks.
    const oneTurnSet = new Set(Array.isArray(oneTurn?.models) ? oneTurn.models.filter((m) => models.includes(m)) : []);
    const oneTurnThreshold = Number.isFinite(oneTurn?.threshold) ? oneTurn.threshold : 0.4;
    if (oneTurnSet.size) rotatedModels = models = models.filter((m) => !oneTurnSet.has(m));
    const policy = (typeof smartPolicy === "string" ? smartPolicy : "smart").toLowerCase();
    const isPerTurn = policy === "per-turn" || sessionSticky === false;
    const isStrict = policy === "strict";

    let switchThreshold = 0.7;
    if (policy === "smart-switch-90") switchThreshold = 0.9;
    else if (policy === "custom" || policy.startsWith("smart-switch") || policy === "smart") {
      const custom = Number(confidenceThreshold);
      if (Number.isFinite(custom) && custom > 0) switchThreshold = custom > 1 ? custom / 100 : custom; // accept 70 as 70%
    }

    // Single exit point for "stay on this model": pins it first, keeps the rest in order.
    const pin = (model) => [model, ...models.filter((m) => m !== model)];

    if (!isPerTurn && sessionId) {
      activeStickyModel = getStickyComboModel(comboName, sessionId, models);
    }

    // Late Jev answer: remember it for this session's next turn (unless the current
    // sticky model is already in the chosen tier — keep its warm prompt cache).
    const onLate = (r) => {
      if (isPerTurn || !sessionId || !r?.choice || !models.includes(r.choice)) return; // one-turn picks never stick
      if (typeof r.confidence !== "number" || r.confidence < switchThreshold) return;
      const current = getStickyComboModel(comboName, sessionId, models);
      if (current === r.choice || (r.peers || []).includes(current)) return;
      setStickyComboModel(comboName, sessionId, r.choice);
      log.info("COMBO", `smart-router late decision → ${r.choice} for next turn (confidence: ${r.confidence})`);
    };

    if (forceModel && models.includes(forceModel)) {
      // Forced lane (X-Jev-Lane / X-Jev-Model): skip Jev, pin the forced model first.
      rotatedModels = pin(forceModel);
      log.info("COMBO", `smart-router [forced] ${forceModel} (lane override)`);
    } else if (activeStickyModel && isStrict) {
      // Strict Lock: re-use sticky model without invoking System One (0ms, 0 extra tokens)
      rotatedModels = pin(activeStickyModel);
      log.info("COMBO", `smart-router [strict] locked session "${sessionId}" → ${activeStickyModel}`);
    } else if (typeof resolveSmartChoice === "function") {
      try {
        const candidates = oneTurnSet.size ? [...models, ...oneTurnSet] : models;
        // Seed with heuristic level so RTK stats still have a level while Jev runs.
        // Confidence sits below the 0.7 lossy gate (chatCore) so Headroom/Caveman stay off
        // for a Jev-late turn; only Jev's own confident answer may enable lossy savers.
        body[SMART_SIGNAL] = { level: getTaskLevel(body), levelConfidence: 0.5, source: "heuristic" };
        const smartResult = await raceSmartChoice(resolveSmartChoice(body, candidates), onLate, smartWaitMs);
        const choice = smartResult?.choice;
        const conf = typeof smartResult?.confidence === "number" ? smartResult.confidence : null;
        // Jev's task level rides on the body (Symbol key: never serialized upstream) so chatCore can gate lossy savers.
        // Spec 036: keep provenance on the signal (router answer vs router fast path) so the
        // trace can say which classifier produced the level. A late answer only updates sticky.
        if (smartResult?.level) body[SMART_SIGNAL] = { level: smartResult.level, levelConfidence: smartResult.levelConfidence ?? null, levelLowProbability: smartResult.levelLowProbability ?? null, source: smartResult.source === "fast-path" ? "fast-path" : "router" };
        let escalated = false;
        if (oneTurnSet.has(choice) && (conf === null || conf >= oneTurnThreshold)) {
          const allowed = typeof oneTurn?.consume === "function" ? await Promise.resolve(oneTurn.consume(choice)).catch(() => true) : true;
          if (allowed) {
            const base = activeStickyModel ? pin(activeStickyModel) : models;
            rotatedModels = [choice, ...base];
            escalated = true;
            log.info("COMBO", `smart-router one-turn escalation → ${choice} (confidence: ${conf ?? "N/A"}); session stays on ${activeStickyModel || "default order"}`);
          } else {
            log.info("COMBO", `smart-router escalation budget for ${choice} used up, staying on regular models`);
          }
        }
        const sameTier = activeStickyModel && (smartResult?.peers || []).includes(activeStickyModel);
        const valid = choice && models.includes(choice);
        const confident = conf !== null && conf >= switchThreshold;

        if (escalated) {
          // handled above
        } else if (activeStickyModel) {
          // Smart Switch (Adaptive): only move off the sticky model when Jev is confident
          // the task changed to a different tier; otherwise keep the warm prompt cache.
          if (valid && confident && choice !== activeStickyModel && !sameTier) {
            rotatedModels = orderModelsByChoice(models, smartResult);
            log.info("COMBO", `smart-router [smart-switch] task changed → switched from ${activeStickyModel} to ${choice} (confidence: ${conf} >= ${switchThreshold})`);
            setStickyComboModel(comboName, sessionId, choice);
            activeStickyModel = choice;
          } else {
            rotatedModels = pin(activeStickyModel);
            log.info("COMBO", `smart-router [smart-switch] retained prompt cache model "${activeStickyModel}"`);
          }
        } else if (valid && !oneTurnSet.has(choice)) {
          // First pick has no warm cache to protect, so Jev's choice always wins; the threshold
          // only gates switching away from a sticky model (above).
          // Turn 1 or per-turn: evaluate System One to select initial model
          rotatedModels = orderModelsByChoice(models, smartResult);
          log.info("COMBO", `smart-router selected ${choice} (confidence: ${conf ?? "N/A"})`);
          if (isPerTurn) jevPick = choice;
          if (!isPerTurn && sessionId) {
            setStickyComboModel(comboName, sessionId, choice);
            activeStickyModel = choice;
          }
        } else {
          log.info("COMBO", choice
            ? `smart-router confidence (${conf}) below threshold (${switchThreshold}), fallback to order: [${models.join(", ")}]`
            : `smart-router no decision, fallback to order: [${models.join(", ")}]`);
        }
      } catch (err) {
        // Fail open: stay on the sticky model if we have one, else default order.
        if (activeStickyModel) rotatedModels = pin(activeStickyModel);
        log.warn("COMBO", `smart-router error, ${activeStickyModel ? `retained model "${activeStickyModel}"` : `fallback to order: [${models.join(", ")}]`}`, { error: err?.message || String(err) });
      }
    } else if (activeStickyModel) {
      rotatedModels = pin(activeStickyModel);
    }
  } else {
    // Apply rotation strategy if enabled
    rotatedModels = getRotatedModels(models, comboName, comboStrategy, comboStickyLimit);
    if (forceModel && models.includes(forceModel)) rotatedModels = [forceModel, ...rotatedModels.filter((m) => m !== forceModel)];
  }

  // Fairness: stale members jump ahead, recently-failed ones drop to the end;
  // forced/sticky model stays first so lane overrides and prompt cache hold.
  // Per-turn: Jev's pick becomes the soft head (stays first unless stale exploration).
  if (health) await hydrateComboFairness(comboName); // failStreak must survive restarts
  // Non-fair combos also advance the per-combo turn counter so a recent failure expires
  // after FAIR_ERR_TURNS turns instead of keeping the member at the bottom forever.
  if (health && !fair) fairnessState(comboName).seq += 1;
  const head = forceModel && models.includes(forceModel) ? forceModel : activeStickyModel;
  if (fair) {
    rotatedModels = fairnessOrdered(rotatedModels, comboName, head, jevPick);
  } else if (health) {
    // Backup path: fairness only runs with shuffle on, so without it a member that just
    // failed (e.g. Jev is paused and nothing reorders) keeps leading every turn and burns
    // the first attempt each time. Bench it to the back instead — no Jev needed.
    const before = rotatedModels;
    rotatedModels = benchOrdered(rotatedModels, comboName, head || jevPick, Date.now(), skipBenched);
    if (rotatedModels[0] !== before[0]) {
      log.info("COMBO", `backup health order (no shuffle/Jev): benched members moved back → ${rotatedModels[0]}`);
    }
  }

  // Immediate demotion (all strategies): a member that failed on the previous turn drops
  // to the bottom of the order on the very next turn (first failure, not after 2 fails).
  // It stays in the combo as the last fallback — not skipped, not removed.
  if (health) {
    const pinned = forceModel && models.includes(forceModel) ? forceModel : null;
    const beforeDemote = rotatedModels[0];
    rotatedModels = demoteFailedToBack(rotatedModels, comboName, pinned, Date.now());
    if (rotatedModels[0] !== beforeDemote) {
      log.info("COMBO", `failed member moved to back → ${rotatedModels[0]}`);
    }
  }

  // Spec 034 FR-002: the fairness path already pushes recently-failed members last; when the
  // skip-benched option is on and a healthy member remains, drop them from this turn entirely.
  if (health && skipBenched && rotatedModels.length > 1) {
    const keepHead = forceModel && models.includes(forceModel) ? forceModel : activeStickyModel;
    const healthy = rotatedModels.filter((m) => m === keepHead || !getComboMemberHealth(comboName, m).benched);
    if (healthy.length) {
      if (healthy.length !== rotatedModels.length) {
        log.info("COMBO", `skip-benched: ${rotatedModels.length - healthy.length} benched member(s) held as fallback`);
      }
      rotatedModels = healthy;
    }
  }

  // A model may answer at most HEAD_STREAK_MAX turns in a row; then reshuffle and move the
  // session sticky to the new head so the following turns stick to it instead.
  if (comboStrategy === "smart" && !(forceModel && models.includes(forceModel))) {
    const before = rotatedModels[0];
    rotatedModels = capHeadStreak(rotatedModels, comboName, sessionId);
    if (rotatedModels[0] !== before && before) {
      log.info("COMBO", `answer streak cap: hit ${HEAD_STREAK_MAX} in a row → reshuffled, now ${rotatedModels[0]}`);
      if (activeStickyModel && sessionId) setStickyComboModel(comboName, sessionId, rotatedModels[0]);
    }
  }

  // Auto-switch: float models that satisfy the request's required capabilities to the front.
  if (autoSwitch) {
    const required = detectRequiredCapabilities(body);
    if (required.size > 0) {
      const reordered = reorderByCapabilities(rotatedModels, required);
      if (reordered[0] !== rotatedModels[0]) {
        log.info("COMBO", `auto-switch for [${[...required].join(",")}] → ${reordered[0]}`);
      }
      rotatedModels = reordered;
    }
  }
  
  // Last resort: pool models run only after every combo model failed (never rotated in).
  const seenExtra = new Set(rotatedModels);
  const rawExtra = [];
  for (const m of (fallbackPool || [])) {
    if (typeof m !== "string" || !m.trim() || seenExtra.has(m)) continue;
    seenExtra.add(m);
    rawExtra.push(m);
  }
  const extra = health && rawExtra.length > 1 ? benchOrdered(rawExtra, comboName, null, Date.now(), skipBenched) : rawExtra;
  if (extra.length) rotatedModels = [...rotatedModels, ...extra];

  // Context-limit pre-check: skip models whose prompt limit is clearly exceeded and
  // demote borderline candidates so small-context models stay in combos for small prompts.
  const precheck = applyContextLimitPrecheck(rotatedModels, body);
  if (precheck.skipped.length > 0 || precheck.demoted.length > 0) {
    const skippedSummary = precheck.skipped.map((s) => `${s.model}(<=${s.limit})`).join(", ");
    const demotedSummary = precheck.demoted.map((d) => `${d.model}(<=${d.limit})`).join(", ");
    log.info(
      "COMBO",
      `context pre-check (~${precheck.estimatedTokens} tokens):` +
        (skippedSummary ? ` skipped [${skippedSummary}]` : "") +
        (demotedSummary ? ` demoted [${demotedSummary}]` : "")
    );
    rotatedModels = precheck.orderedModels;
  }

  let lastError = null;
  let refusedProvider = null;
  let earliestRetryAfter = null;
  let lastStatus = null;
  let lastKind = null;
  let requestScopedResult = null;
  const attemptErrors = []; // { model, status, kind, error } per failed attempt
  // Spec 036: record the turn's difficulty + provenance on the run (heuristic seed survives
  // a missing/slow/failed Jev; only a Jev answer inside the wait window overwrites it).
  const smartSignal = body?.[SMART_SIGNAL] || null;
  const trace = startComboTrace(comboName, comboStrategy, rotatedModels, {
    level: normalizeLevel(smartSignal?.level ?? getTaskLevel(body)),
    levelSource: canonicalLevelSource(smartSignal?.source ?? "heuristic"),
    precheck: {
      estimatedTokens: precheck.estimatedTokens,
      skipped: precheck.skipped,
      demoted: precheck.demoted,
    },
  });
  // Spec 018 T031: surface skipped candidates in comboTrace for observability.
  for (const s of precheck.skipped || []) {
    try {
      trace.skipped(
        s.model,
        200,
        `skipped: estimated ~${s.estimatedTokens} tokens > limit ${s.limit}`
      );
    } catch { /* fail-open */ }
  }

  // Spec 034 FR-008: bounded parallel probing for large combos. Only the leading
  // probeMaxParallel members are raced; the first 2xx wins and the rest are aborted.
  // The winning response is prefetched into the normal loop, which still peeks/validates
  // it exactly like a sequential attempt. Losers are our cancellations, not member
  // failures, so they are never written to member health.
  let prefetched = null;
  if (health && probeThreshold > 0 && probeMaxParallel > 1 && rotatedModels.length >= probeThreshold) {
    const probeCount = Math.min(probeMaxParallel, rotatedModels.length);
    const indexes = Array.from({ length: probeCount }, (_, k) => k);
    const controllers = new Map();
    const probeResults = new Map();
    const remaining = new Set(indexes);
    let winner = null;
    await new Promise((resolve) => {
      for (const idx of indexes) {
        const ctrl = new AbortController();
        controllers.set(idx, ctrl);
        if (signal) {
          if (signal.aborted) ctrl.abort(signal.reason);
          else signal.addEventListener?.("abort", () => ctrl.abort(signal?.reason), { once: true });
        }
        trace.trying(idx);
        let timer = null;
        if (attemptTimeoutMs > 0) {
          timer = setTimeout(() => {
            ctrl.abort(new Error("PROBE_TIMEOUT"));
            finish({ idx, timeout: true });
          }, attemptTimeoutMs);
        }
        const finish = (outcome) => {
          if (timer) { clearTimeout(timer); timer = null; }
          if (!remaining.has(idx)) return;
          if (outcome.result) probeResults.set(idx, outcome.result);
          remaining.delete(idx);
          if (outcome.result?.ok && !winner) winner = outcome;
          if (winner || remaining.size === 0) resolve();
        };
        const modelStr = rotatedModels[idx];
        let reqModel = body;
        try {
          const shaped = normalizeRequestForModel(body, modelStr);
          if (shaped && shaped.skip) {
            finish({ idx, error: new Error(`skipped: request shape (${shaped.reason})`) });
            continue;
          }
          if (shaped && shaped !== body) reqModel = shaped;
        } catch {}
        Promise.resolve()
          .then(() => trace.run(idx, () => handleSingleModel(reqModel, modelStr, ctrl.signal)))
          .then((result) => finish({ idx, result }))
          .catch((error) => finish({ idx, error }));
      }
    });
    for (const [idx, ctrl] of controllers) {
      if (winner && idx === winner.idx) continue;
      ctrl.abort(new Error("PROBE_LOST"));
      // A losing probe may have already answered: release its body so the upstream
      // stream/usage path is not left holding an unread response.
      try { probeResults.get(idx)?.body?.cancel?.().catch?.(() => {}); } catch { /* ignore */ }
    }
    if (winner) {
      // Abort any probe that answered after the winner, so its upstream body is released.
      for (const idx of indexes) {
        if (idx === winner.idx) continue;
        if (trace.note) trace.note(idx, { probe: "cancelled" });
      }
      if (trace.note) trace.note(winner.idx, { probe: "won" });
      prefetched = { index: winner.idx, response: winner.result, used: false };
      if (winner.idx !== 0) {
        rotatedModels = [rotatedModels[winner.idx], ...rotatedModels.filter((_, k) => k !== winner.idx)];
        prefetched.index = 0;
      }
      log.info("COMBO", `parallel probe: ${probeCount} candidates, winner ${rotatedModels[0]}; sequential fallback for the rest`);
    } else {
      for (const idx of indexes) if (trace.note) trace.note(idx, { probe: "failed" });
      log.info("COMBO", `parallel probe: ${probeCount} candidates all failed, falling back to sequential probing`);
    }
  }

  for (let i = 0; i < rotatedModels.length; i++) {
    let modelStr = rotatedModels[i];
    // Request-shape normalization (fail-open): skip models that violate known
    // constraints; clamp/strip per-model before dispatch.
    let requestForModel = body;
    try {
      const shaped = normalizeRequestForModel(body, modelStr);
      if (shaped && shaped.skip) {
        log.info("COMBO", `request-shape skip ${modelStr}: ${shaped.reason}`);
        trace.failed(i, 0, `skipped: request shape (${shaped.reason})`);
        continue;
      }
      if (shaped && shaped !== body) requestForModel = shaped;
    } catch (e) {
      log.warn("COMBO", `request-shape normalization failed (fail-open)`, { error: e?.message || String(e) });
    }
    // Client aborted (disconnect/cancel): stop immediately, no failover, no health penalty.
    if (signal?.aborted) {
      log.info("COMBO", `Client aborted (${signal.reason?.message || "abort"}), stopping combo loop`);
      trace.finish(i, 499, "client aborted");
      return new Response(null, { status: 499 });
    }
    // Same provider refused this prompt; its other members would refuse it too.
    if (refusedProvider && parseModel(modelStr).provider === refusedProvider) {
      trace.failed(i, 200, `skipped: ${refusedProvider} refused`);
      continue;
    }
    log.info("COMBO", `Trying model ${i + 1}/${rotatedModels.length}: ${modelStr}`);
    trace.trying(i);
    const prefetchedResult = prefetched && prefetched.index === i && !prefetched.used ? prefetched.response : null;
    if (prefetchedResult) prefetched.used = true;

    const attemptController = new AbortController();
    let attemptTimedOut = false;
    let attemptTimer = null;
    const onClientAbort = () => attemptController.abort(signal?.reason);
    if (signal) {
      if (signal.aborted) onClientAbort();
      else signal.addEventListener?.("abort", onClientAbort, { once: true });
    }
    const clientAborted = () => Boolean(signal?.aborted);

    try {
      const wantsSignal = Boolean(signal) || attemptTimeoutMs > 0 || hedgeDelayMs > 0;
      // Start one candidate attempt (own controller + optional per-attempt timeout).
      // Resolves to { result } | { __timeout: true } | { error }; never rejects, so a
      // losing hedge branch cannot surface as an unhandled rejection.
      const startAttempt = (index, controller) => {
        let timer = null;
        let timedOut = false;
        const promise = new Promise((resolve) => {
          if (attemptTimeoutMs > 0) {
            timer = setTimeout(() => {
              timedOut = true;
              controller.abort(new Error("ATTEMPT_TIMEOUT"));
              resolve({ __timeout: true });
            }, attemptTimeoutMs);
          }
          Promise.resolve()
            .then(() => trace.run(index, () => (wantsSignal
              ? handleSingleModel(requestForModel, rotatedModels[index], controller.signal)
              : handleSingleModel(requestForModel, rotatedModels[index]))))
            .then((result) => resolve({ result }))
            .catch((error) => resolve({ error }))
            .finally(() => { if (timer) clearTimeout(timer); });
        });
        return { index, controller, promise, timedOut: () => timedOut };
      };
      const linkClientAbort = (controller) => {
        if (!signal) return;
        if (signal.aborted) controller.abort(signal.reason);
        else signal.addEventListener?.("abort", () => controller.abort(signal?.reason), { once: true });
      };

      // Spec 034 FR-004/FR-005: bounded hedging. `maxInFlight` caps how many member
      // attempts may run at once (leader + hedges); extra candidates beyond that wait
      // for the normal sequential loop. The first successful branch wins and every
      // outstanding hedge is cancelled.
      const hedgeFanout = Math.max(0, Math.min(Math.max(1, Number(maxInFlight) || 1) - 1, rotatedModels.length - i - 1));
      let result;
      if (prefetchedResult) {
        result = prefetchedResult;
      } else if (hedgeDelayMs > 0 && hedgeFanout > 0) {
        const primary = startAttempt(i, attemptController);
        const attempts = [{ attempt: primary, hedged: false }];
        const isOk = (o) => Boolean(o && !o.error && !o.__timeout && o.result?.ok);
        let hedgeTimer = null;
        let hedgesStarted = false;
        let settled = 0;
        let winner = null;
        const failures = [];
        let resolveRace;
        const race = new Promise((resolve) => { resolveRace = resolve; });
        const track = (entry) => {
          entry.attempt.promise.then((outcome) => {
            settled++;
            if (isOk(outcome) && !winner) {
              winner = { outcome, attempt: entry.attempt, hedged: entry.hedged };
              resolveRace(winner);
              return;
            }
            if (!winner) failures.push({ outcome, attempt: entry.attempt, hedged: entry.hedged });
            // Do not settle on failures alone while the hedge timer is still pending: a fast
            // primary failure must still get its hedge chance (pre-rewrite behaviour).
            if (!winner && hedgesStarted && settled === attempts.length) resolveRace(null);
          }).catch(() => {
            if (!winner) {
              settled++;
              if (hedgesStarted && settled === attempts.length) resolveRace(null);
            }
          });
        };
        track(attempts[0]);
        hedgeTimer = setTimeout(() => {
          hedgeTimer = null;
          hedgesStarted = true;
          for (let k = 1; k <= hedgeFanout; k++) {
            const ctrl = new AbortController();
            linkClientAbort(ctrl);
            const h = startAttempt(i + k, ctrl);
            const entry = { attempt: h, hedged: true };
            attempts.push(entry);
            track(entry);
          }
          if (!winner && settled === attempts.length) resolveRace(null);
        }, hedgeDelayMs);
        const raced = await race;
        if (hedgeTimer) { clearTimeout(hedgeTimer); hedgeTimer = null; }
        if (raced && isOk(raced.outcome)) {
          winner = raced;
        } else if (!winner && failures.length) {
          // All branches failed: prefer the primary's failure (historical behaviour).
          winner = failures.find((f) => !f.hedged) || failures[failures.length - 1];
        }
        // Cancel every branch that did not win; cancel its body if it already answered.
        for (const entry of attempts) {
          if (winner && entry.attempt === winner.attempt) continue;
          entry.attempt.controller.abort(new Error("HEDGE_LOST"));
          entry.attempt.promise.then((o) => { try { o?.result?.body?.cancel?.(); } catch { /* ignore */ } }).catch(() => {});
        }
        if (!winner) throw new Error("hedge: all attempts failed");
        if (winner.hedged) {
          i = winner.attempt.index;
          modelStr = rotatedModels[i];
          log.info("COMBO", `hedge: candidate ${i + 1} won after ${hedgeDelayMs}ms, ${attempts.length - 1} slower branch(es) aborted`);
        }
        if (winner.outcome.error) throw winner.outcome.error;
        attemptTimedOut = Boolean(winner.outcome.__timeout);
        result = attemptTimedOut
          ? new Response(
            JSON.stringify({ error: { message: `Attempt timed out after ${attemptTimeoutMs}ms` } }),
            { status: 504, headers: { "Content-Type": "application/json" } }
          )
          : winner.outcome.result;
      } else {
        let attemptPromise;
        let timeoutPromise = null;
        let timeoutResponse = null;
        if (attemptTimeoutMs > 0) {
          timeoutResponse = new Response(
            JSON.stringify({ error: { message: `Attempt timed out after ${attemptTimeoutMs}ms` } }),
            { status: 504, headers: { "Content-Type": "application/json" } }
          );
          timeoutPromise = new Promise((resolve) => {
            attemptTimer = setTimeout(() => {
              attemptTimedOut = true;
              attemptController.abort(new Error("ATTEMPT_TIMEOUT"));
              resolve(timeoutResponse);
            }, attemptTimeoutMs);
          });
        }
        // Only pass the abort signal when the caller actually configured cancellation
        // (client disconnect, per-attempt timeout, or hedging). Default combos keep the
        // historical two-argument call so existing single-model handlers are untouched.
        // Legacy combo callback contract: the 3rd argument is the attempt AbortSignal.
        // chat.js distinguishes it from the boolean isPanel used by panel/worker calls.
        attemptPromise = trace.run(i, () => (wantsSignal
          ? handleSingleModel(requestForModel, modelStr, attemptController.signal)
          : handleSingleModel(requestForModel, modelStr)));
        attemptPromise.catch?.(() => {});
        result = timeoutPromise ? await Promise.race([attemptPromise, timeoutPromise]) : await attemptPromise;
        // Keep the attempt timer running through the peek: a hung upstream that accepts the
        // connection but never sends a first byte must fail within attemptTimeoutMs too.
      }

      if (clientAborted()) {
        if (attemptTimer) { clearTimeout(attemptTimer); attemptTimer = null; }
        log.info("COMBO", `Client aborted during ${modelStr}, stopping without penalty`);
        trace.finish(i, 499, "client aborted");
        return new Response(null, { status: 499 });
      }
      if (attemptTimedOut) {
        if (attemptTimer) { clearTimeout(attemptTimer); attemptTimer = null; }
        // Per-attempt timeout: treat as 504 transient, advance to the next model.
        log.warn("COMBO", `Model ${modelStr} timed out after ${attemptTimeoutMs}ms, trying next`);
        lastError = `Attempt timed out after ${attemptTimeoutMs}ms`;
        if (!lastStatus) lastStatus = 504;
        lastKind = ERROR_KIND.TRANSIENT;
        attemptErrors.push({ model: modelStr, status: 504, kind: ERROR_KIND.TRANSIENT, error: lastError });
        if (health) markComboMember(comboName, modelStr, true, false, dropFails, ERROR_KIND.TRANSIENT, lastError);
        trace.failed(i, 504, lastError, ERROR_KIND.TRANSIENT);
        if (attemptController.signal.aborted) { /* already aborted */ }
        continue;
      }
      
      // Success (2xx). A 2xx is necessary but NOT sufficient: Gemini aborts (e.g.
      // MALFORMED_FUNCTION_CALL) still return 200 and stream empty content, which would
      // otherwise be delivered as a successful empty answer with no failover.
      // Peek the stream for real content before committing to this candidate.
      if (result.ok) {
        let peeked = null;
        try {
          peeked = await peekComboResponse(result, log);
        } catch (peekErr) {
          if (attemptTimer) { clearTimeout(attemptTimer); attemptTimer = null; }
          if (attemptTimedOut) {
            log.warn("COMBO", `Model ${modelStr} timed out during peek after ${attemptTimeoutMs}ms, trying next`);
            lastError = `Attempt timed out after ${attemptTimeoutMs}ms`;
            if (!lastStatus) lastStatus = 504;
            lastKind = ERROR_KIND.TRANSIENT;
            attemptErrors.push({ model: modelStr, status: 504, kind: ERROR_KIND.TRANSIENT, error: lastError });
            if (health) markComboMember(comboName, modelStr, true, false, dropFails, ERROR_KIND.TRANSIENT, lastError);
            trace.failed(i, 504, lastError, ERROR_KIND.TRANSIENT);
            // Spec 040 US1: group-aware fallback on peek-timeout too.
            await injectGroupFallback(i, modelStr, rotatedModels, trace, log);
            continue;
          }
          // peekStreamForContent is written not to throw; if reconstruction/Response
          // construction ever does, result.body is already locked by getReader() and can no
          // longer be streamed. Returning `result` would hand the client a locked, unreadable
          // body. Degrade to a clean, valid (empty) SSE stream instead.
          // Still a transport fault on this candidate only: drop sticky and fail over to
          // the next model instead of ending the whole combo on the first peek error.
          const peekMsg = `empty-peek error: ${peekErr?.message || peekErr}`;
          log.warn("COMBO", `${peekMsg} on ${modelStr}`);
          if (comboStrategy === "smart" && sessionId && modelStr === activeStickyModel) clearStickyComboSession(sessionId);
          lastError = peekMsg;
          if (!lastStatus) lastStatus = 502;
          if (!lastKind) lastKind = ERROR_KIND.TRANSIENT;
          if (!requestScopedResult) requestScopedResult = null;
          attemptErrors.push({ model: modelStr, status: 502, kind: ERROR_KIND.TRANSIENT, error: peekMsg });
          if (health) markComboMember(comboName, modelStr, true, false, dropFails, ERROR_KIND.TRANSIENT, peekMsg);
          trace.failed(i, 502, peekMsg);
          if (i === rotatedModels.length - 1) {
            trace.finish(i, 200, "empty-peek error");
            return new Response("data: [DONE]\n\n", {
              status: 200,
              headers: { "Content-Type": "text/event-stream" },
            });
          }
          // Spec 040 US1: stream reconstruction/transport fault advances to the next peer.
          await injectGroupFallback(i, modelStr, rotatedModels, trace, log);
          continue;
        }
        if (attemptTimer) { clearTimeout(attemptTimer); attemptTimer = null; }
        if (attemptTimedOut) {
          log.warn("COMBO", `Model ${modelStr} timed out during peek after ${attemptTimeoutMs}ms, trying next`);
          try { peeked?.response?.body?.cancel?.(); } catch { /* ignore */ }
          lastError = `Attempt timed out after ${attemptTimeoutMs}ms`;
          if (!lastStatus) lastStatus = 504;
          lastKind = ERROR_KIND.TRANSIENT;
          attemptErrors.push({ model: modelStr, status: 504, kind: ERROR_KIND.TRANSIENT, error: lastError });
          if (health) markComboMember(comboName, modelStr, true, false, dropFails, ERROR_KIND.TRANSIENT, lastError);
          trace.failed(i, 504, lastError, ERROR_KIND.TRANSIENT);
          // Spec 040 US1: the in-try peek/deadline timeout path (hung upstream that
          // closes with no bytes instead of throwing) must also promote an equivalent peer.
          await injectGroupFallback(i, modelStr, rotatedModels, trace, log);
          continue;
        }

        if (!peeked) {
          // Non-streaming (or non-SSE) response — not this peek's job. The zero-content
          // JSON check still applies on a non-final seat.
          const isLastModel = i === rotatedModels.length - 1;
          const contentType = result.headers?.get?.("content-type") || "";
          // A 2xx JSON body can still be a quota/allowance wall instead of model output
          // (e.g. Synap402). Check that first, on EVERY seat including the last: the wall
          // must never be delivered as an answer.
          let wallText = "";
          let echoText = "";
          if (contentType.includes("application/json")) {
            try {
              const peekBody = await result.clone().json();
              const noticeText = noticeTextFromBody(peekBody);
              if (noticeText) {
                wallText = summarizeNotice(noticeText);
              } else {
                const echoed = echoedContextFromBody(peekBody);
                if (echoed) {
                  echoText = summarizeNotice(echoed, 200);
                } else if (!isLastModel && isZeroContentResponse(peekBody)) {
                  log.warn("COMBO", `Model ${modelStr} returned HTTP 200 with zero usable content, falling back to next model`);
                  if (comboStrategy === "smart" && sessionId && modelStr === activeStickyModel) {
                    clearStickyComboSession(comboName, sessionId);
                  }
                  lastError = "Zero usable content";
                  lastStatus = 200;
                  if (health) markComboMember(comboName, modelStr, true, false, dropFails, ERROR_KIND.TRANSIENT, lastError);
                  trace.failed(i, 200, lastError);
                  // Spec 040 US1: empty 2xx generation is a transient failover class too.
                  await injectGroupFallback(i, modelStr, rotatedModels, trace, log);
                  continue;
                }
              }
            } catch {
              // Ignore JSON parse errors
            }
          }

          if (wallText) {
            if (comboStrategy === "smart" && sessionId && modelStr === activeStickyModel) {
              clearStickyComboSession(comboName, sessionId);
            }
            log.warn("COMBO", `Model ${modelStr} returned a quota notice, falling back to next model`, { notice: wallText });
            lastError = `Quota/allowance wall: ${wallText}`;
            if (!lastStatus) lastStatus = 429;
            lastKind = ERROR_KIND.QUOTA;
            if (health) markComboMember(comboName, modelStr, true, false, dropFails, ERROR_KIND.QUOTA, lastError, { resetAtMs: wallResetMs(wallText) });
            trace.failed(i, 200, lastError, ERROR_KIND.QUOTA);
            continue;
          }

          if (echoText) {
            if (comboStrategy === "smart" && sessionId && modelStr === activeStickyModel) {
              clearStickyComboSession(comboName, sessionId);
            }
            log.warn("COMBO", `Model ${modelStr} echoed harness context, falling back to next model`, { echo: echoText });
            trace.note?.(i, { echoBlocked: true, echoMarker: detectInternalEchoMarker(echoText) || "context" });
            lastError = `Echoed harness context: ${echoText}`;
            if (!lastStatus) lastStatus = 502;
            lastKind = ERROR_KIND.TRANSIENT;
            if (health) markComboMember(comboName, modelStr, true, false, dropFails, ERROR_KIND.TRANSIENT, lastError);
            trace.failed(i, 200, lastError, ERROR_KIND.TRANSIENT);
            continue;
          }

          log.info("COMBO", `Model ${modelStr} succeeded`);
          if (health) markComboMember(comboName, modelStr, false, false, dropFails);
          trace.answered(i);
          if (comboStrategy === "smart") recordComboAnswer(comboName, sessionId, modelStr);
          return continueJsonOnLength(result, { body, models: rotatedModels, from: i, handleSingleModel, log, ...continuationOptions(body, trace, i) });
        }

        if (peeked.outcome === "notice") {
          // Provider answered 200 with a quota / allowance wall streamed as content.
          // Cancel the wall body so it is never delivered, then fail over.
          peeked.response.body?.cancel?.().catch(() => {});
          if (comboStrategy === "smart" && sessionId && modelStr === activeStickyModel) {
            clearStickyComboSession(comboName, sessionId);
          }
          const wallText = summarizeNotice(peeked.text);
          log.warn("COMBO", `Model ${modelStr} streamed a quota notice, falling back to next model`, { notice: wallText });
          lastError = `Quota/allowance wall: ${wallText}`;
          if (!lastStatus) lastStatus = 429;
          lastKind = ERROR_KIND.QUOTA;
          if (health) markComboMember(comboName, modelStr, true, false, dropFails, ERROR_KIND.QUOTA, lastError, { resetAtMs: wallResetMs(wallText) });
          trace.failed(i, 200, lastError, ERROR_KIND.QUOTA);
          continue;
        }

        if (peeked.outcome === "echo") {
          peeked.response.body?.cancel?.().catch(() => {});
          if (comboStrategy === "smart" && sessionId && modelStr === activeStickyModel) {
            clearStickyComboSession(comboName, sessionId);
          }
          const echoText = summarizeNotice(peeked.text, 200);
          log.warn("COMBO", `Model ${modelStr} streamed echoed harness context, falling back to next model`, { echo: echoText });
          trace.note?.(i, { echoBlocked: true, echoMarker: detectInternalEchoMarker(peeked.text) || "context" });
          lastError = `Echoed harness context: ${echoText}`;
          if (!lastStatus) lastStatus = 502;
          lastKind = ERROR_KIND.TRANSIENT;
          if (health) markComboMember(comboName, modelStr, true, false, dropFails, ERROR_KIND.TRANSIENT, lastError);
          trace.failed(i, 200, lastError, ERROR_KIND.TRANSIENT);
          continue;
        }

        if (peeked.outcome === "content") {
          log.info("COMBO", `Model ${modelStr} succeeded${peeked.timedOut ? " (peek deadline; committed)" : ""}`);
          if (health) markComboMember(comboName, modelStr, false, false, dropFails);
          trace.answered(i);
          if (comboStrategy === "smart") recordComboAnswer(comboName, sessionId, modelStr);
          return continueOnLength(wrapMidStreamRecovery(peeked.response, {
            enabled: midStreamRecovery,
            onBroken: (err) => {
              const msg = err ? String(err.message || err) : "";
              log.warn("COMBO", `Model ${modelStr} stream dropped mid-way${msg ? ": " + msg : ""}`);
              if (health) markComboMember(comboName, modelStr, true, false, dropFails, ERROR_KIND.TRANSIENT, "mid-stream drop");
            },
          }), { body, models: rotatedModels, from: i, handleSingleModel, log, ...continuationOptions(body, trace, i) });
        }

        // Empty generation. Fall through to the next candidate unless this is a legitimately
        // empty class (content filter) or the last candidate — in which case return the
        // (empty) response as-is, preserving prior behaviour rather than manufacturing a 5xx.
        const reasonLabel = peeked.finishReason || "no-content";
        const isLast = i === rotatedModels.length - 1;
        const noRetry = isNoRetryFinish(peeked.finishReason);
        const modelProvider = parseModel(modelStr).provider;
        const otherProviderLeft = rotatedModels.slice(i + 1).some((m) => parseModel(m).provider !== modelProvider);
        // Spec 044 additive hook: on the FINAL candidate, a retryable abnormal/capacity terminal
        // (insufficient_system_resource / other / failed / empty-abort) with no fallback left is
        // normalized to a clear gateway error instead of a raw empty 200 that clients surface as a
        // generic "finish_reason: other". Safety no-retry blocks and ambiguous no-signal empties
        // keep the existing passthrough/logging below. Pure insertion; WIP branches preserved.
        if (isLast && !noRetry && isRetryableAbnormalFinish(peeked.finishReason)) {
          const abnormalReason = String(peeked.finishReason || "abnormal_terminal").slice(0, 80);
          log.warn("COMBO", `Model ${modelStr} abnormal terminal (${reasonLabel}) on last candidate; returning normalized error`);
          trace.finish(i, 502, `abnormal terminal (${reasonLabel})`);
          try { peeked.response.body?.cancel?.().catch(() => {}); } catch { /* noop */ }
          const message = `Upstream ended abnormally (${abnormalReason}); all fallback workers were exhausted. Retry shortly or switch model/route.`;
          return new Response(
            JSON.stringify({ error: { message, type: "server_error", code: "abnormal_terminal", upstream_status: 200, finish_reason: abnormalReason } }),
            { status: 502, headers: { "Content-Type": "application/json", "Access-Control-Allow-Origin": "*" } },
          );
        }
        if (isLast || (noRetry && !otherProviderLeft)) {
          log.warn("COMBO", `Model ${modelStr} returned empty (${reasonLabel}) — ${noRetry ? "no-retry class, no other provider left" : "last candidate"}, returning as-is`);
          trace.finish(i, 200, `empty (${reasonLabel})`);
          return peeked.response;
        }
        if (noRetry) refusedProvider = modelProvider;

        log.warn("COMBO", `Model ${modelStr} returned empty (${reasonLabel}) — falling through to next candidate`);
        if (comboStrategy === "smart" && sessionId && modelStr === activeStickyModel) {
          clearStickyComboSession(comboName, sessionId);
        }
        // Drain/close the discarded stream in the background so its usage logging still runs.
        peeked.response.body?.cancel?.().catch(() => {});
        lastError = `empty generation (${reasonLabel})`;
        if (health) markComboMember(comboName, modelStr, true, false, dropFails, ERROR_KIND.TRANSIENT, lastError);
        trace.failed(i, 200, lastError);
        if (!lastStatus) lastStatus = 502;
        // Spec 040 US1: group-aware fallback on empty/aborted/timeout-ended
        // streams too. A hung upstream that returns headers then closes with no
        // bytes (or aborts on the attempt timer) lands here instead of throwing
        // into the catch-timeout branch; without this call the rotation just
        // continues to the immediate next member and never promotes an
        // equivalent same-group peer queued later (e.g. [A, C, B] -> C, not B).
        await injectGroupFallback(i, modelStr, rotatedModels, trace, log);
        continue;
      }

      if (attemptTimer) { clearTimeout(attemptTimer); attemptTimer = null; }
      // If the model that failed was the session-sticky model, clear it so next turns re-evaluate
      if (comboStrategy === "smart" && sessionId && modelStr === activeStickyModel) {
        clearStickyComboSession(comboName, sessionId);
      }

      // Extract error info from response
      let errorText = result.statusText || "";
      let retryAfter = null;
      let upstreamStatus = null;
      try {
        const errorBody = await result.clone().json();
        errorText = errorBody?.error?.message || errorBody?.error || errorBody?.message || errorText;
        // unavailableResponse() nests retryAfter under error; older bodies put it at top level.
        retryAfter = errorBody?.error?.retryAfter || errorBody?.retryAfter || null;
        // chat.js puts the real provider status here when it wraps a lockout in a synthetic 503.
        upstreamStatus = Number(errorBody?.error?.upstream_status) || null;
      } catch {
        // Ignore JSON parse errors
      }

      // Track earliest retryAfter across all combo models
      if (retryAfter && (!earliestRetryAfter || new Date(retryAfter) < new Date(earliestRetryAfter))) {
        earliestRetryAfter = retryAfter;
      }

      // Normalize error text to string (Worker-safe)
      if (typeof errorText !== "string") {
        try { errorText = JSON.stringify(errorText); } catch { errorText = String(errorText); }
      }

      // Check if should fallback to next model
      const { provider, model: parsedModelName } = parseModel(modelStr);
      const effectiveStatus = upstreamStatus || result.status;
      if (effectiveStatus === 400) {
        const learnedLimit = learnPromptLimitFromError(provider, parsedModelName, errorText);
        if (learnedLimit) {
          log.info("COMBO", `Learned prompt limit ${learnedLimit} for ${provider}/${parsedModelName} from 400 error`);
          try { registerShapeConstraint(provider, parsedModelName, { promptTokenLimit: learnedLimit, source: "learned" }); } catch { /* fail-open */ }
        }
        const learnedMaxTokens = parseMaxTokensCapFromError(errorText);
        if (learnedMaxTokens) {
          try { registerShapeConstraint(provider, parsedModelName, { maxTokensCap: learnedMaxTokens, source: "learned" }); } catch { /* fail-open */ }
        }
      }
      const { shouldFallback, cooldownMs, requestScoped, kind, deprecated } = checkFallbackError(effectiveStatus, errorText, 0, provider);
      // Ponytail note: `kind` is intentionally used to avoid dropping members on
      // rotatable failures (auth quench, quota exhaustion, transient network).
      // Only a genuine "model gone" (kind="model") counts as a permanent death,
      // because retrying after a day/week is unlikely to revive a deleted alias.

      if (!shouldFallback && !requestScoped) {
        log.warn("COMBO", `Model ${modelStr} failed (no fallback)`, { status: result.status });
        trace.finish(i, result.status, errorText);
        return result;
      }

      // A request-scoped 4xx (validation failure, unsupported parameter, context
      // overflow) says this member cannot serve THIS request — not that the
      // credential is unhealthy. Members run on different providers with
      // different validation, so the next member may well serve it. Advance
      // without a cooldown, and without waiting: there is nothing to recover.
      // checkFallbackError() reports no account fallback here on purpose (a
      // request-scoped fault must not evict a healthy account from rotation).
      if (requestScoped) {
        log.warn("COMBO", `Model ${modelStr} rejected the request (${result.status}), trying next`, { status: result.status });
        lastError = errorText || String(result.status);
        if (!lastStatus) lastStatus = result.status;
        if (!requestScopedResult) requestScopedResult = result;
        attemptErrors.push({ model: modelStr, status: result.status, kind: kind || "request", error: errorText || String(result.status) });
        // Request-scoped faults are the payload's problem, not the model's: never touch
        // fairness/health state here (fail/errSeq must stay clean).
        trace.failed(i, result.status, errorText, kind);
        // Spec 040 US1: group-aware fallback on request-scoped 4xx too.
        await injectGroupFallback(i, modelStr, rotatedModels, trace, log);
        continue;
      }

      // Transient 502/503/504: no cross-model sleep. Sleeping burns the client's wall
      // clock for a provider that a sibling model can serve right now.
      // Fallback to next model
      lastError = errorText || String(result.status);
      if (!lastStatus) lastStatus = result.status;
      lastKind = kind;
      attemptErrors.push({ model: modelStr, status: result.status, kind: kind || "unknown", error: errorText || String(result.status) });
      // Mark dead only for genuinely-irreversible membership faults. Quota / auth /
      // transient-class errors still rotate (shouldFallback=true) but shouldn't
      // drain failStreak toward the COMBO_DROP_FAILS removal threshold, because the
      // member would otherwise be evicted even though rotating through another
      // account or waiting a reset is enough to recover.
      const isDropWorthy = !requestScoped && shouldFallback && kind === ERROR_KIND.MODEL;
      // kind always rides along (even when the member isn't drop-worthy): the bench window
      // differs per failure class — a network blip cools off in 30s, quota/auth for minutes.
      if (health) {
        let resetAtMs = null;
        if (kind === ERROR_KIND.QUOTA) {
          const now = Date.now();
          // 1) retryAfter from body (ISO timestamp or seconds)
          if (retryAfter) {
            const ts = Date.parse(retryAfter);
            if (Number.isFinite(ts) && ts > now) resetAtMs = ts;
            else if (/^\d+$/.test(String(retryAfter))) {
              const n = Number(retryAfter);
              const ms = n < 1e12 ? n * 1000 : n;
              if (ms > now) resetAtMs = ms;
            }
          }
          // 2) retry-after header (seconds or HTTP-date)
          if (!resetAtMs) {
            const h = result?.headers?.get?.("retry-after");
            if (h) {
              const ts = Date.parse(h);
              if (Number.isFinite(ts) && ts > now) resetAtMs = ts;
              else if (/^\d+(?:\.\d+)?$/.test(String(h).trim())) {
                const ms = now + Number(h) * 1000;
                if (ms > now) resetAtMs = ms;
              }
            }
          }
          // 3) parse from error text
          if (!resetAtMs) resetAtMs = parseResetMs(errorText, now) || wallResetMs(errorText, now);
        }
        markComboMember(comboName, modelStr, true, isDropWorthy, dropFails, requestScoped ? null : kind, errorText, { deprecated: Boolean(deprecated), resetAtMs });
      }
      trace.failed(i, result.status, errorText, kind);
      log.warn("COMBO", `Model ${modelStr} failed, trying next`, { status: result.status });
      // Spec 037: group-aware fallback injection before the loop advances.
      await injectGroupFallback(i, modelStr, rotatedModels, trace, log);
    } catch (error) {
      if (attemptTimer) { try { clearTimeout(attemptTimer); } catch { /* ignore */ } attemptTimer = null; }
      // Client aborted while this attempt was in flight: stop now, do NOT
      // fail over to a backup (the client is gone) and do NOT penalize health.
      if (clientAborted()) {
        log.info("COMBO", `Client aborted during ${modelStr}, stopping without penalty`);
        trace.finish(i, 499, "client aborted");
        return new Response(null, { status: 499 });
      }
      if (attemptTimedOut || error?.message === "ATTEMPT_TIMEOUT" || error?.name === "TimeoutError" || error?.code === "ABORT_ERR") {
        // Per-attempt timeout: 504 transient, advance to the next model.
        log.warn("COMBO", `Model ${modelStr} timed out, trying next`);
        lastError = "Attempt timed out";
        if (!lastStatus) lastStatus = 504;
        lastKind = ERROR_KIND.TRANSIENT;
        attemptErrors.push({ model: modelStr, status: 504, kind: ERROR_KIND.TRANSIENT, error: lastError });
        if (health) markComboMember(comboName, modelStr, true, false, dropFails, ERROR_KIND.TRANSIENT, lastError);
        trace.failed(i, 504, lastError, ERROR_KIND.TRANSIENT);
        // Spec 040 US1: group-aware fallback on timeout.
        await injectGroupFallback(i, modelStr, rotatedModels, trace, log);
        continue;
      }
      // Catch unexpected exceptions to ensure fallback continues
      if (comboStrategy === "smart" && sessionId && modelStr === activeStickyModel) {
        clearStickyComboSession(comboName, sessionId);
      }
      lastError = error.message || String(error);
      if (!lastStatus) lastStatus = 500;
      lastKind = ERROR_KIND.NETWORK;
      attemptErrors.push({ model: modelStr, status: 500, kind: ERROR_KIND.NETWORK, error: lastError });
      // A throw is a transport/internal fault (socket reset, DNS, abort, semaphore),
      // never a confirmed "model gone" — it must not count toward auto-drop, but it does
      // bench the member after a repeat so it stops leading while Jev is unavailable.
      if (health) markComboMember(comboName, modelStr, true, false, dropFails, lastKind, lastError);
      trace.failed(i, 500, lastError, lastKind);
      log.warn("COMBO", `Model ${modelStr} threw error, trying next`, { error: lastError });
      // Spec 040 US1: group-aware fallback on transport/exception.
      await injectGroupFallback(i, modelStr, rotatedModels, trace, log);
    }
  }

  // At least one member rejected the request itself. Hand back that member's own
  // response — status and body — rather than the synthesized envelope below: the
  // synthesized one reaches the client as a 200 carrying an error object, which
  // reads as an empty success, and it buries the member that named the real cause.
  // This is also what the caller saw before combos advanced on these errors.
  trace.finish(null);
  // Spec 042: fire combo-fail once on final combo execution failure (after all fallback/attempts),
  // never on success and never per member drop.
  try {
    const rep = requestScopedResult
      ? null
      : (attemptErrors.find((a) => a.kind !== ERROR_KIND.CREDENTIAL) || attemptErrors[0] || null);
    const payload = {
      combo: comboName,
      model: rep?.model || attemptErrors[0]?.model || "",
      status: requestScopedResult ? requestScopedResult.status : (rep?.status || lastStatus || 503),
      err: rep?.error || lastError || "All combo models unavailable",
      kind: rep?.kind || lastKind || "",
      attempts: attemptErrors.length,
    };
    fireAgentAutomation("combo-fail", payload).catch(() => {});
  } catch { /* fail-open: automation must never break combo response */ }

  if (requestScopedResult) {
    log.warn("COMBO", `No model served the request; returning the first request-scoped failure (${requestScopedResult.status})`);
    return requestScopedResult;
  }

  // All models failed
  // Use 503 (Service Unavailable) rather than 406 (Not Acceptable) — 406 implies
  // the request itself is invalid, but here the providers are simply unavailable
  // or have no active credentials. 503 is more accurate and retryable by clients.
  const allDisabled = lastKind === ERROR_KIND.CREDENTIAL;
  // Pick ONE representative failure so `status` and `error.message` come from the
  // same attempt (they must not disagree). Prefer a non-credential failure with a
  // meaningful 4xx/5xx; fall back to the first attempt that failed.
  const representative =
    attemptErrors.find((a) => a.kind !== ERROR_KIND.CREDENTIAL && a.status && a.status < 500) ||
    attemptErrors.find((a) => a.kind !== ERROR_KIND.CREDENTIAL) ||
    attemptErrors[0] ||
    null;
  const status = allDisabled ? 503 : (representative?.status || lastStatus || 503);
  const baseMsg = representative ? `${representative.model}: ${representative.error}` : (lastError || "All combo models unavailable");
  const attemptsSummary = attemptErrors.length > 1
    ? ` | attempts: ${attemptErrors.map((a) => `${a.model} [${a.status}] ${a.kind}: ${a.error}`).join(" | ")}`
    : "";
  const msg = `${baseMsg}${attemptsSummary}`;

  if (earliestRetryAfter) {
    const retryHuman = formatRetryAfter(earliestRetryAfter);
    log.warn("COMBO", `All models failed | ${msg} (${retryHuman})`);
    return unavailableResponse(status, msg, earliestRetryAfter, retryHuman);
  }

  log.warn("COMBO", `All models failed | ${msg}`);
  return new Response(
    JSON.stringify({ error: { message: msg } }),
    { status, headers: { "Content-Type": "application/json" } }
  );
}

/**
 * Extract assistant text from a non-stream completion across formats
 * (OpenAI chat, Claude messages, Gemini, OpenAI Responses). Returns "" if none.
 * Panel responses are already translated to the client format by chatCore, so the
 * leaf content→string step reuses the translator's own extractTextContent.
 */
function sanitizePanelText(text) {
  if (!text || isEchoedContextResponse(text)) return "";
  return stripSystemReminders(text).trim();
}

function extractPanelText(json) {
  if (!json || typeof json !== "object") return "";

  // OpenAI chat completion
  const choice = json.choices?.[0];
  if (choice) {
    const msg = choice.message ?? choice.delta ?? {};
    const t = extractTextContent(msg.content);
    if (t.trim()) return sanitizePanelText(t);
    const reasoning = typeof msg.reasoning_content === "string"
      ? msg.reasoning_content
      : (typeof msg.reasoning === "string" ? msg.reasoning : "");
    if (reasoning.trim()) return sanitizePanelText(reasoning);
    if (typeof choice.text === "string" && choice.text.trim()) return sanitizePanelText(choice.text);
  }

  // Claude messages (text blocks share OpenAI's {type:"text"} shape)
  const claudeText = extractTextContent(json.content);
  if (claudeText.trim()) return sanitizePanelText(claudeText);
  if (Array.isArray(json.content)) {
    const thinkingText = json.content
      .filter((b) => b && (b.type === "thinking" || b.type === "redacted_thinking") && typeof b.thinking === "string")
      .map((b) => b.thinking)
      .join("\n");
    if (thinkingText.trim()) return sanitizePanelText(thinkingText);
  }

  // Gemini (parts carry .text without a type discriminator)
  const parts = json.candidates?.[0]?.content?.parts;
  if (Array.isArray(parts)) {
    const t = parts.map((p) => p?.text || "").join("");
    if (t.trim()) return sanitizePanelText(t);
  }

  // OpenAI Responses API
  if (Array.isArray(json.output)) {
    const t = json.output
      .flatMap((o) => (Array.isArray(o.content) ? o.content.map((c) => c?.text || "") : []))
      .join("");
    if (t.trim()) return sanitizePanelText(t);
  }

  return "";
}

/**
 * Append a synthesized user turn to whichever message array the request format uses.
 * Preserves the original conversation + system prompt so the judge has full context.
 */
function appendUserTurn(body, text) {
  const next = { ...body };
  if (Array.isArray(body.messages)) {
    next.messages = [...body.messages, { role: "user", content: text }];
  } else if (Array.isArray(body.input)) {
    next.input = [...body.input, { role: "user", content: text }];
  } else if (Array.isArray(body.contents)) {
    next.contents = [...body.contents, { role: "user", parts: [{ text }] }];
  } else {
    next.messages = [{ role: "user", content: text }];
  }
  return next;
}

/**
 * Build the judge directive. Per OpenRouter's Fusion design, the judge does NOT
 * merge — it analyzes (consensus / contradictions / partial coverage / unique
 * insights / blind spots) then writes one answer grounded in that analysis.
 * ~3/4 of fusion's quality lift comes from this synthesis step.
 *
 * Sources are anonymized ("Source N") so the judge weighs substance, not the
 * reputation of a model brand.
 */
function buildJudgePrompt(answers) {
  const panel = answers
    .map((a, i) => `[Source ${i + 1}]\n${a.text}`)
    .join("\n\n");

  return [
    `You are the JUDGE in a model-fusion panel. ${answers.length} expert models independently answered the user's most recent request. Their responses are below, anonymized by source.`,
    "",
    "Do NOT mention that multiple models were used, and do NOT refer to the sources. Produce ONE authoritative final answer addressed directly to the user.",
    "",
    "First, internally analyze the panel along these dimensions: consensus (points most sources agree on — treat as higher-confidence), contradictions (where they disagree — resolve with your own judgment), partial coverage, unique insights only one source surfaced, and blind spots every source missed. Then write the best possible final answer grounded in that analysis — more complete and correct than any single response, with no filler.",
    "",
    "=== PANEL RESPONSES ===",
    panel,
    "=== END PANEL RESPONSES ===",
    "",
    "Now write the final answer to the user's original request.",
  ].join("\n");
}

// Fusion tuning. Overridable per-combo via settings.comboStrategies[name].

// Short-lived cooldown for panel models that just returned 429/503, so a later fusion
// run does not keep hammering a rate-limited upstream. In-memory, per process.
const PANEL_COOLDOWN_MS = 5 * 60 * 1000;
const panelCooldown = new Map();
function isPanelCoolingDown(model) { return (panelCooldown.get(model) || 0) > Date.now(); }
function markPanelCooldown(model) { panelCooldown.set(model, Date.now() + PANEL_COOLDOWN_MS); }
export function clearPanelCooldown() { panelCooldown.clear(); }

const FUSION_DEFAULTS = {
  minPanel: 2,             // answers needed before stragglers get a grace window
  stragglerGraceMs: 8000,  // wait this long for laggards once quorum is reached
  panelHardTimeoutMs: 90000, // absolute cap so one hung model can't stall forever
  taskLevels: true,         // L1–L2 trivial turns skip the panel and answer with the judge alone
};

// Resolve a Response (or {__error}) within ms; the loser keeps running but is ignored.
function withTimeout(promise, ms) {
  return new Promise((resolve) => {
    const t = setTimeout(() => resolve({ __timeout: true }), ms);
    Promise.resolve(promise)
      .then((v) => { clearTimeout(t); resolve(v); })
      .catch((e) => { clearTimeout(t); resolve({ __error: e }); });
  });
}

/**
 * Collect panel responses with quorum-grace: as soon as `minPanel` calls succeed,
 * start a short grace timer for the rest, then proceed with whatever arrived. This
 * caps the straggler penalty (the slowest model otherwise dominates wall time) while
 * still preferring a full panel when everyone is fast. Bounded by a hard timeout.
 * Returns a sparse array aligned to `calls` (undefined = not yet / dropped).
 */
function collectPanel(calls, { minPanel, stragglerGraceMs, panelHardTimeoutMs }) {
  return new Promise((resolve) => {
    const out = new Array(calls.length);
    let settled = 0;
    let ok = 0;
    let finished = false;
    let graceTimer = null;
    const finish = () => {
      if (finished) return;
      finished = true;
      clearTimeout(hardTimer);
      if (graceTimer) clearTimeout(graceTimer);
      resolve(out);
    };
    const hardTimer = setTimeout(finish, panelHardTimeoutMs);
    calls.forEach((p, i) => {
      Promise.resolve(p)
        .then((v) => { out[i] = v; })
        .catch((e) => { out[i] = { __error: e }; })
        .finally(() => {
          settled++;
          if (out[i] && out[i].ok) ok++;
          if (settled === calls.length) return finish();
          if (ok >= minPanel && !graceTimer) graceTimer = setTimeout(finish, stragglerGraceMs);
        });
    });
  });
}

/**
 * Handle a fusion combo: fan the prompt out to every panel model in parallel,
 * then a judge model synthesizes one final answer from all panel responses.
 *
 * Panel calls are forced non-streaming with tools stripped (the judge needs
 * complete prose to synthesize). The judge call keeps the client's original
 * stream flag + tools, so streaming and downstream tool use still work.
 *
 * Speed: quorum-grace collection caps the straggler penalty. Quality: the judge
 * runs the consensus/contradiction/blind-spot analysis before writing.
 *
 * Degrades gracefully: 0 panel answers -> 503, exactly 1 -> return it directly.
 *
 * @param {Object} options
 * @param {Object} options.body - Request body (client format)
 * @param {string[]} options.models - Panel model strings
 * @param {Function} options.handleSingleModel - (body, modelStr) => Promise<Response>
 * @param {Object} options.log - Logger
 * @param {string} [options.comboName] - Combo name (logging)
 * @param {string} [options.judgeModel] - Judge model; falls back to panel[0]
 * @param {Object} [options.tuning] - Override FUSION_DEFAULTS (minPanel, grace, timeout)
 * @returns {Promise<Response>}
 */
// A new user prompt, not a tool-result step of an agent loop.
function isFreshUserTurn(body) {
  const turn = body.messages || body.input || body.contents;
  const last = Array.isArray(turn) ? turn[turn.length - 1] : null;
  return last?.role === "user" && !(Array.isArray(last.content) && last.content.some((c) => c?.type === "tool_result"));
}

// Same rule as the main combo path: only "model gone" (404/410/deprecated) drops a panel/worker.
// 5xx/429/503 are rotatable or transient; a drop is permanent, so never drop on them.
// A 404 "No active credentials" is a config gap, not a deleted model: classify the text too.
const isDeadStatus = (code, text = "") => checkFallbackError(code, text).kind === ERROR_KIND.MODEL;
const markPanel = (comboName, model, ok, code, dropFails, text = "", upstreamStatus = null) => {
  const effectiveCode = upstreamStatus || code;
  const classified = ok ? null : checkFallbackError(effectiveCode, text);
  if (!comboName) return classified;
  const dead = !ok && classified?.kind === ERROR_KIND.MODEL;
  const deprecated = !ok && Boolean(classified?.deprecated);
  // Bench (not drop) on the rotatable classes so a flapping panel model stops leading.
  const kind = ok ? null : classified?.kind || null;
  const resetAtMs = (!ok && kind === ERROR_KIND.QUOTA) ? (parseResetMs(text) || wallResetMs(text)) : null;
  markComboMember(comboName, model, !ok, dead, dropFails, dead ? ERROR_KIND.MODEL : kind, ok ? null : text, { deprecated, resetAtMs });
  return classified;
};
const errInfo = async (res) => {
  try {
    const j = await res?.clone?.().json?.();
    const raw = j?.error?.message || j?.message || j?.error || "";
    const text = typeof raw === "string" ? raw : JSON.stringify(raw);
    const upstreamStatus = Number(j?.error?.upstream_status) || null;
    return { text, upstreamStatus };
  } catch {
    return { text: "", upstreamStatus: null };
  }
};

export async function handleFusionChat({ body, models, handleSingleModel, log, comboName, judgeModel, tuning, dropFails = COMBO_DROP_FAILS, signal = null, attemptTimeoutMs = 0, hedgeDelayMs = 0, midStreamRecovery = false }) {
  handleSingleModel = await wrapHandleSingleModelForThinking(handleSingleModel, comboName, log);
  const panel = Array.isArray(models) ? models.filter(Boolean) : [];
  if (panel.length === 0) {
    return new Response(
      JSON.stringify({ error: { message: "Fusion combo has no models" } }),
      { status: 400, headers: { "Content-Type": "application/json" } }
    );
  }

  // A single-model fusion has nothing to fuse — just answer directly.
  if (panel.length === 1) {
    return handleSingleModel(body, panel[0]);
  }

  const cfg = { ...FUSION_DEFAULTS, ...(tuning || {}) };
  const minPanel = Math.min(Math.max(2, cfg.minPanel), panel.length);
  const judge = judgeModel && judgeModel.trim() ? judgeModel.trim() : panel[0];
  // Opt-in (fusionTuning.freshTurnsOnly): in an agent tool loop the panel already deliberated
  // on the user turn, so tool-result steps go to the judge alone instead of re-running the panel.
  if (cfg.freshTurnsOnly && !isFreshUserTurn(body)) return handleSingleModel(body, judge);
  
  // Opt-in (fusionTuning.taskLevels): L1–L2 trivial tasks answer with the judge alone, no panel.
  const level = getTaskLevel(body);
  if (cfg.taskLevels && level <= 2) {
    log.info("FUSION", `Combo "${comboName}" L${level} simple task: skipping panel, judge="${judge}" only`);
    return handleSingleModel(body, judge);
  }
  
  log.info("FUSION", `Combo "${comboName}" L${level} | panel=${panel.length} [${panel.join(", ")}] | judge=${judge} | quorum=${minPanel}`);

  // 1. Fan out to the panel in parallel: non-streaming, tools stripped (we want prose).
  const { tools, tool_choice, stream_options, ...rest } = body;
  // Fusion runs panel models non-streaming; drop stream_options too, or providers
  // like DeepSeek reject it with "stream_options should be set along with stream = true".
  // See issue #3024.
  const panelBody = { ...rest, stream: false };

  // Flatten tool turns to prose so panel models keep context without emitting tool_calls.
  if (Array.isArray(panelBody.messages)) {
    panelBody.messages = flattenToolHistory(panelBody.messages);
  } else if (Array.isArray(panelBody.input)) {
    panelBody.input = flattenToolHistory(panelBody.input);
  }

  const t0 = Date.now();
  // Skip panel models currently cooling down; if that empties the panel, fall back to all.
  const activePanel = panel.filter((m) => !isPanelCoolingDown(m));
  const runPanel = activePanel.length >= 2 ? activePanel : panel;
  const calls = runPanel.map((m) => withTimeout(handleSingleModel(panelBody, m, true), cfg.panelHardTimeoutMs));
  const settled = await collectPanel(calls, { ...cfg, minPanel });
  log.info("FUSION", `fan-out collected in ${Date.now() - t0}ms`);

  // 2. Collect successful answers.
  const answers = [];
  let panelRequestScopedResult = null;
  let panelEarliestRetryAfter = null;
  let panelLastError = "All fusion panel models failed";
  let panelLastStatus = 503;
  for (let i = 0; i < settled.length; i++) {
    const res = settled[i];
    const model = runPanel[i];
    if (!res) { log.warn("FUSION", `Panel ${model} dropped (straggler/timeout)`); continue; }
    if (res.__timeout) { log.warn("FUSION", `Panel ${model} timed out`); markPanel(comboName, model, false, 504, dropFails); panelLastStatus = 504; panelLastError = "Panel timed out"; continue; }
    if (res.__error) { log.warn("FUSION", `Panel ${model} threw`, { error: res.__error?.message || String(res.__error) }); markPanel(comboName, model, false, 500, dropFails); panelLastStatus = 500; panelLastError = res.__error?.message || String(res.__error); continue; }
    if (!res.ok) {
      log.warn("FUSION", `Panel ${model} failed`, { status: res.status });
      const { text, upstreamStatus } = await errInfo(res);
      const classified = markPanel(comboName, model, false, res.status, dropFails, text, upstreamStatus);
      const effectiveStatus = upstreamStatus || res.status;
      if (classified?.requestScoped && !panelRequestScopedResult) {
        panelRequestScopedResult = res;
        panelLastStatus = effectiveStatus;
        panelLastError = text || panelLastError;
      } else {
        panelLastStatus = effectiveStatus || panelLastStatus;
        panelLastError = text || panelLastError;
        const retryAfter = (await res.clone().json().catch(() => null))?.error?.retryAfter || (await res.clone().json().catch(() => null))?.retryAfter || null;
        if (retryAfter && (!panelEarliestRetryAfter || new Date(retryAfter) < new Date(panelEarliestRetryAfter))) {
          panelEarliestRetryAfter = retryAfter;
        }
      }
      if (res.status === 429 || res.status === 503 || classified?.kind === ERROR_KIND.MODEL) markPanelCooldown(model);
      continue;
    }
    markPanel(comboName, model, true, 200, dropFails);
    try {
      const json = await res.clone().json();
      const text = extractPanelText(json);
      if (text) {
        answers.push({ model, text });
        log.info("FUSION", `Panel ${model} ok (${text.length} chars)`);
      } else {
        log.warn("FUSION", `Panel ${model} returned empty content`);
      }
    } catch (e) {
      log.warn("FUSION", `Panel ${model} unparseable`, { error: e.message || String(e) });
    }
  }

  // 3. Degrade gracefully when the panel is too thin to fuse.
  if (answers.length === 0) {
    log.warn("FUSION", "All panel models failed");
    if (panelRequestScopedResult) return panelRequestScopedResult;
    if (panelEarliestRetryAfter) {
      return unavailableResponse(panelLastStatus || 503, panelLastError, panelEarliestRetryAfter, formatRetryAfter(panelEarliestRetryAfter));
    }
    return new Response(
      JSON.stringify({ error: { message: panelLastError || "All fusion panel models failed" } }),
      // Keep the historical 503 for a thin panel: members failing with 5xx is
      // "unavailable", not a client-visible 500 from the fusion layer itself.
      { status: 503, headers: { "Content-Type": "application/json" } }
    );
  }
  if (answers.length === 1) {
    // One survivor is not a fusion panel anymore, but it is still a single point of
    // failure: the survivor may be rate-limited on the very next stream. Route it
    // through combo failover so the remaining panel members can serve if it does not.
    const survivor = answers[0].model;
    const survivorModels = [...new Set([survivor, ...panel.filter((m) => m !== survivor)])];
    log.info("FUSION", `Only ${survivor} answered — routing through combo failover [${survivorModels.join(", ")}]`);
    return handleComboChat({
      body,
      models: survivorModels,
      handleSingleModel,
      log,
      comboName: comboName ? `${comboName}::survivor` : undefined,
      comboStrategy: "fallback",
      autoSwitch: false,
      sessionSticky: false,
      dropFails,
      signal,
      attemptTimeoutMs,
      hedgeDelayMs,
      midStreamRecovery,
    });
  }

  // 4. Judge analyzes + writes one final answer (streams to client if requested).
  const judgeCandidates = [...new Set([judge, ...runPanel.filter((m) => m !== judge), ...panel.filter((m) => m !== judge)])];
  log.info("FUSION", `Judging ${answers.length} answers with ${judgeCandidates[0]} (candidates=${judgeCandidates.length})`);

  const runJudge = async (answerSet) => {
    const judgeBody = appendUserTurn(body, buildJudgePrompt(answerSet));
    return handleComboChat({
      body: judgeBody,
      models: judgeCandidates,
      handleSingleModel,
      log,
      comboName: comboName ? `${comboName}::judge` : undefined,
      comboStrategy: "fallback",
      autoSwitch: false,
      sessionSticky: false,
      dropFails,
      signal,
      attemptTimeoutMs,
      hedgeDelayMs,
      midStreamRecovery,
    });
  };

  let judgeRes = await runJudge(answers);
  // Context overflow fallback: trim panel answers progressively.
  if (!judgeRes?.ok && answers.length > 2) {
    try {
      const j = await judgeRes.clone().json();
      const msg = (j?.error?.message || j?.message || "").toString();
      if (/context|too long|token|length|maximum/i.test(msg)) {
        const trimmed = answers
          .map((a) => ({ ...a, text: a.text.length > 2000 ? a.text.slice(0, 2000) + "\n...[truncated]" : a.text }))
          .slice(0, Math.max(2, Math.ceil(answers.length / 2)));
        log.warn("FUSION", `Judge context overflow, retrying with trimmed answers (${trimmed.length})`);
        judgeRes = await runJudge(trimmed);
      }
    } catch {}
  }
  return judgeRes;
}

// Orchestrate tuning. Overridable per-combo via settings.comboStrategies[name].orchestrateTuning.
// reviewRounds: planner checks worker results and resends rejected ones with feedback (capped at 2).
// maxTokens: rough input-token budget (chars/4) for one orchestrated turn; 0 = unlimited.
const ORCHESTRATE_DEFAULTS = {
  maxSubtasks: 6,
  plannerTimeoutMs: 60000,
  // Dedicated OUTPUT token budget for the internal planner/panel call. The planner must not
  // inherit a tiny client answer cap (which truncates plans and triggers length-continuation
  // chaining across slow planner members). Overridable per combo via
  // comboStrategies[name].orchestrateTuning.plannerMaxTokens (spec 035 FR-001).
  plannerMaxTokens: 2048,
  // Simple fresh-turn fast path (spec 035 FR-003). Disabled by default so existing
  // plan-execute combos keep the full planning behaviour until explicitly tuned.
  fastPath: { enabled: false, maxInputChars: 4000, requireNoTools: true, maxTaskLevel: 2 },
  // Panel-scoped length-continuation bounds (spec 035 FR-005). 0 = no override, so the
  // global continuation bounds (COMBO_CONTINUE_MAX_HOPS) stay in effect by default.
  continuation: { panelMaxHops: 0, maxAddedMs: 0 },
  workerTimeoutMs: 120000,
  reviewRounds: 0,
  maxTokens: 0,
};

// ponytail: chars/4 estimate, not a tokenizer; good enough for a budget guard.
const estTokens = (v) => Math.ceil((typeof v === "string" ? v : JSON.stringify(v ?? "")).length / 4);

// profiles: { model: "role: X; cost: tier; ..." | null } from llmStats, so the planner assigns by capability.
// `need` is optional: the ranking layer turns it into a concrete worker pick (assign), and the
// planner's own `worker` stays the fallback when ranking cannot participate.
const ORCHESTRATE_NEEDS = ["coding", "reasoning", "agent", "chat"];
function buildPlannerPrompt(max, workers, profiles = {}) {
  const list = workers.map((w) => (profiles[w] ? `- ${w} (${profiles[w]})` : `- ${w}`)).join("\n");
  return [
    "You are the PLANNER of a multi-agent team. Decide whether the user's latest request benefits from being split into independent subtasks that worker models solve in parallel (research angles, separate components, alternatives to compare).",
    `Available workers (pick the one whose role fits; prefer cheaper ones for simple subtasks):\n${list}\nWorkers see ONLY their instruction, not this conversation, so put every needed fact into it. Never include secrets, API keys or credentials.`,
    `Reply with ONLY a JSON object: {"subtasks":[{"title":"...","worker":"one of the available workers","need":"coding|reasoning|agent|chat (optional, the capability the subtask needs)","instruction":"self-contained instruction with all needed context"}]} using 2-${max} subtasks, or {"subtasks":[]} when the request is simple, conversational, or not parallelizable.`,
  ].join("\n");
}

// Lenient: planners wrap JSON in prose or fences. Anything unparseable yields `fallback`.
function parseJsonObject(text) {
  const m = typeof text === "string" ? text.match(/\{[\s\S]*\}/) : null;
  if (!m) return null;
  try { return JSON.parse(m[0]); } catch { return null; }
}

function parsePlan(text, max, workers = [], vocab = null) {
  const list = parseJsonObject(text)?.subtasks;
  if (!Array.isArray(list)) return [];
  return list
    .filter((s) => s && typeof s.instruction === "string" && s.instruction.trim())
    .slice(0, max)
    .map((s, i) => ({
      title: String(s.title || `Subtask ${i + 1}`),
      instruction: s.instruction.trim(),
      // Unknown or absent capability → null: assignment then falls back to fit/price, as before.
      need: Array.isArray(vocab) && vocab.includes(s?.need) ? s.need : null,
      worker: workers.includes(s.worker) ? s.worker : workers[i % workers.length],
    }));
}

// Worker sees only its instruction: no history, no client system prompt (keeps context small,
// avoids leaking the conversation and provider-specific history fields like reasoning_content).
function isolatedTurn(base, text) {
  const { system, instructions, systemInstruction, ...b } = base;
  for (const k of ["messages", "input", "contents"]) if (Array.isArray(b[k])) b[k] = [];
  return appendUserTurn(b, text);
}

function buildWorkerPrompt(s, feedback) {
  const lines = [`You are a WORKER on a team. Do ONLY this task and return the result, no preamble.\n\nTask: ${s.title}\n${s.instruction}`];
  if (feedback) lines.push(`\nYour previous answer was rejected by the reviewer:\n${feedback}\nFix it and return the full corrected result.`);
  return lines.join("\n");
}

function buildReviewPrompt(results) {
  const body = results.map((r, i) => `[${i}] ${r.title}\n${r.text}`).join("\n\n");
  return [
    "You are the REVIEWER. Check each worker result below against the subtask you planned for the user's request.",
    'Reply with ONLY a JSON object: {"retry":[{"index":0,"feedback":"what is wrong and what to fix"}]} listing results that are wrong, incomplete or off-task, or {"retry":[]} when all are acceptable.',
    "",
    "=== WORKER RESULTS ===",
    body,
    "=== END WORKER RESULTS ===",
  ].join("\n");
}

function buildSynthesisPrompt(results) {
  const body = results.map((r) => `[${r.title}]\n${r.text}`).join("\n\n");
  return [
    "Your team of workers finished the subtasks you planned. Their results are below.",
    "Do NOT mention workers or subtasks. Verify the results, resolve conflicts with your own judgment, fill gaps, then write ONE complete final answer to the user's original request.",
    "",
    "=== WORKER RESULTS ===",
    body,
    "=== END WORKER RESULTS ===",
  ].join("\n");
}

const TOOL_RESULT_THRESHOLD = 6000;
const toolResultCache = new Map();

function toolResultText(msg) {
  if (typeof msg?.content === "string") return msg.content;
  if (Array.isArray(msg?.content)) return msg.content.map((p) => p?.text || "").join("\n");
  if (msg?.content != null) return JSON.stringify(msg.content);
  return "";
}

async function summarizeOne(text, handleSingleModel, model) {
  const prompt = [
    "Summarize the following tool result for a planner agent.",
    "Return ONLY JSON: {\"summary\":\"...\",\"keyFacts\":[\"...\"],\"verbatim\":[\"critical lines verbatim\"]}.",
    "Keep error messages, stack traces, file paths, numbers and identifiers verbatim in `verbatim`.",
    "If the summary is insufficient, the caller may request the full content by emitting [NEED_FULL:<handle>].",
    "",
    "=== TOOL RESULT ===",
    text.slice(0, 40000),
    "=== END ===",
  ].join("\n");
  try {
    const res = await handleSingleModel({ messages: [{ role: "user", content: prompt }], stream: false }, model, true);
    if (!res?.ok) return null;
    const j = await res.clone().json().catch(() => null);
    const txt = extractPanelText(j);
    const parsed = parseJsonObject(txt);
    if (parsed?.summary) return parsed;
  } catch {}
  return null;
}

async function summarizeLargeToolResults(body, handleSingleModel, model, log, sessionId = null) {
  let clone;
  try { clone = JSON.parse(JSON.stringify(body || {})); } catch { clone = body ? { ...body } : {}; }
  const keys = ["messages", "input", "contents"];
  for (const k of keys) {
    const arr = clone?.[k];
    if (!Array.isArray(arr)) continue;
    for (let i = 0; i < arr.length; i++) {
      const m = arr[i];
      const t = toolResultText(m);
      if (t.length <= TOOL_RESULT_THRESHOLD) continue;
      const handle = `tr:${sessionId || "anon"}:${Date.now()}:${i}`;
      toolResultCache.set(handle, t);
      const parsed = await summarizeOne(t, handleSingleModel, model);
      const replacement = parsed
        ? `SUMMARY: ${parsed.summary}\nKEY FACTS: ${(parsed.keyFacts || []).join("; ")}\nVERBATIM:\n${(parsed.verbatim || []).join("\n")}\n[FULL CONTENT CACHED AS ${handle}; length=${t.length}]`
        : `TOOL RESULT (truncated, full cached as ${handle}):\n${t.slice(0, 1500)}\n...\n${t.slice(-1500)}`;
      if (typeof m.content === "string") m.content = replacement;
      else if (Array.isArray(m.content)) m.content = [{ type: "text", text: replacement }];
      else m.content = replacement;
      log?.info?.("ORCHESTRATE", `Summarized large tool result ${t.length} -> ${replacement.length} (handle ${handle})`);
    }
  }
  return clone;
}

/**
 * Handle an orchestrate combo: a planner splits the request into subtasks and assigns
 * each to a combo model (round-robin when it names none/an unknown one), workers solve
 * them in parallel seeing only their instruction, the planner optionally reviews and
 * resends rejected results, then synthesizes.
 *
 * Only a fresh user turn is orchestrated; tool-result turns of an agent loop go
 * straight to the planner so one task is planned once, not every tool step.
 * Planner/worker calls are non-streaming and tool-free; the final call keeps the
 * client's stream flag + tools. Any planning/worker failure degrades to the planner
 * answering directly.
 *
 * @param {Object} options - same shape as handleFusionChat; plannerModel falls back to models[0]
 */
export async function handleOrchestrateChat({ body, models, handleSingleModel, log, comboName, plannerModel, tuning, profiles, sessionId = null, dropFails = COMBO_DROP_FAILS, assign = null, pickPlanner = null, signal = null, attemptTimeoutMs = 0, hedgeDelayMs = 0, midStreamRecovery = false }) {
  handleSingleModel = await wrapHandleSingleModelForThinking(handleSingleModel, comboName, log);
  const workers = Array.isArray(models) ? models.filter(Boolean) : [];
  // Auto planner: only when the combo names none. `pickPlanner` is injected by the caller
  // (open-sse never imports src/), and returning null keeps today's workers[0].
  const explicitPlanner = plannerModel && plannerModel.trim() ? plannerModel.trim() : null;
  let roleEnabled = true;
  try { roleEnabled = await isGroupingEnabled(); } catch { roleEnabled = true; }
  let autoPlanner = null;
  let planningPool = workers;
  if (!explicitPlanner && roleEnabled) {
    try {
      const filtered = await filterPoolForRole(workers, "planning");
      if (Array.isArray(filtered) && filtered.length) planningPool = filtered;
    } catch { planningPool = workers; }
  }
  if (!explicitPlanner) {
    try {
      if (planningPool.length && pickPlanner) {
        const picked = pickPlanner(planningPool);
        autoPlanner = (typeof picked === "string" ? picked : null) || null;
      }
    } catch { autoPlanner = null; }
    if (!autoPlanner && planningPool.length) autoPlanner = planningPool[0];
  }
  const planner = explicitPlanner || autoPlanner || workers[0];
  if (!planner) {
    return new Response(
      JSON.stringify({ error: { message: "Orchestrate combo has no models" } }),
      { status: 400, headers: { "Content-Type": "application/json" } }
    );
  }
  // Spec 040 US2: worker pool filtered by execute role; planner excluded; fail-open.
  let workerPool = workers;
  if (roleEnabled) {
    const nonPlanner = workers.filter((m) => m !== planner);
    const base = nonPlanner.length ? nonPlanner : [planner];
    try {
      const filtered = await filterPoolForRole(base, "execute");
      workerPool = Array.isArray(filtered) && filtered.length ? filtered : base;
    } catch { workerPool = base; }
  }
  // Role-filter metadata captured for trace note (best-effort, attached after trace creation).
  const roleFilterMeta = roleEnabled ? { role: "execute", inputCount: workers.length, outputCount: workerPool.length, excluded: workers.filter((m) => !workerPool.includes(m)) } : null;
  // planning meta for trace (best-effort)
  const planningMeta = roleEnabled ? { role: "planning", inputCount: workers.length, outputCount: planningPool.length, excluded: workers.filter((m) => !planningPool.includes(m)) } : null;
  
  // Scale subtasks by task level: L1–L2 no split, L3 = maxSubtasks, L4 = 2x. Workers are
  // assigned round-robin, so more subtasks than workers still spreads load across every model.
  const level = getTaskLevel(body);
  const cfg = { ...ORCHESTRATE_DEFAULTS, ...(tuning || {}) };
  cfg.maxSubtasks = level <= 2 ? 1 : level >= 4 ? cfg.maxSubtasks * 2 : cfg.maxSubtasks;
  
  const comboFallbackModels = [...new Set([planner, ...workerPool.filter((m) => m !== planner)])];
  const fallbackDirect = async (excludeFailedPlanner = false) => {
    const chosen = excludeFailedPlanner
      ? [...workers.filter((m) => m !== planner), planner]
      : comboFallbackModels;
    log.info("ORCHESTRATE", `Fallback via combo: [${chosen.join(", ")}]`);
    return handleComboChat({
      body,
      models: chosen,
      handleSingleModel,
      log,
      comboName: comboName ? `${comboName}::orchestrate-fallback` : undefined,
      comboStrategy: "fallback",
      autoSwitch: false,
      sessionSticky: false,
      dropFails,
      signal,
      attemptTimeoutMs,
      hedgeDelayMs,
      midStreamRecovery,
    });
  };

  if (!isFreshUserTurn(body) || workers.length === 0) {
    // B-safe: summarize oversized tool results before the planner reads them,
    // keeping verbatim anchors so critical details are not lost.
    const summarized = await summarizeLargeToolResults(body, handleSingleModel, workerPool[0] || workers[0], log, sessionId);
    let res = await handleSingleModel(summarized, planner);
    // On-demand expansion: if planner asks for full raw via [NEED_FULL:handle],
    // re-run once with that tool result restored in full.
    try {
      const data = await res.clone().json().catch(() => null);
      const txt = extractPanelText(data) || "";
      const m = txt.match(/\[NEED_FULL:([^\]]+)\]/);
      if (m && toolResultCache.has(m[1])) {
        const full = toolResultCache.get(m[1]);
        const expanded = JSON.parse(JSON.stringify(summarized));
        for (const k of ["messages", "input", "contents"]) {
          const arr = expanded?.[k];
          if (!Array.isArray(arr)) continue;
          for (const msg of arr) {
            const t = toolResultText(msg);
            if (t.includes(m[1])) {
              if (typeof msg.content === "string") msg.content = full;
              else if (Array.isArray(msg.content)) msg.content = [{ type: "text", text: full }];
            }
          }
        }
        res = await handleSingleModel(expanded, planner);
      }
    } catch {}
    return res;
  }


  const { tools, tool_choice, stream_options, ...rest } = body;
  const base = { ...rest, stream: false };
  if (Array.isArray(base.messages)) base.messages = flattenToolHistory(base.messages);
  else if (Array.isArray(base.input)) base.input = flattenToolHistory(base.input);
  const askPlanner = async (prompt) => {
    const res = await withTimeout(handleSingleModel(appendUserTurn(base, prompt), planner, true), cfg.plannerTimeoutMs);
    if (!res?.ok) {
      const code = res?.__timeout ? 504 : res?.status ?? 500;
      const { text, upstreamStatus } = res?.__timeout || res?.__error ? { text: "", upstreamStatus: null } : await errInfo(res);
      markPanel(comboName, planner, false, code, dropFails, text, upstreamStatus);
      return { text: "", failed: true, timeout: Boolean(res?.__timeout) };
    }
    markPanel(comboName, planner, true, 200, dropFails);
    try { return { text: extractPanelText(await res.clone().json()), failed: false, timeout: false }; } catch { return { text: "", failed: false, timeout: false }; }
  };
  // Budget: plan + synthesis each read the conversation once, each review round once more.
  const budget = Number(cfg.maxTokens) || 0;
  const reviewRounds = Math.min(Number(cfg.reviewRounds) || 0, 2);
  const convCost = estTokens(base.messages || base.input || base.contents) * (2 + reviewRounds);
  if (budget && convCost > budget) {
    log.info("ORCHESTRATE", `Combo "${comboName}" over budget before planning (${convCost} > ${budget}), planner answers directly`);
    return handleSingleModel(body, planner);
  }

  // 1. Plan. `plan.failed` marks an errored/timeout call so failover skips that model;
  // a healthy planner that answers "no split needed" still goes direct (US2).
  const plan = await askPlanner(buildPlannerPrompt(cfg.maxSubtasks, workerPool, profiles || {}));
  let subtasks = parsePlan(plan.text, cfg.maxSubtasks, workerPool, ORCHESTRATE_NEEDS);
  if (budget) {
    let used = convCost;
    subtasks = subtasks.filter((s) => (used += estTokens(s.instruction)) <= budget);
  }
  log.info("ORCHESTRATE", `Combo "${comboName}" | planner=${planner}${autoPlanner ? " (auto)" : ""} | subtasks=${subtasks.length}`);
  if (plan.failed) return fallbackDirect(true);
  if (subtasks.length < 2) return handleSingleModel(body, planner);

  // 1b. Ranking-driven assignment (optional injection). A null record means "no opinion",
  // so the planner's pick stands and behaviour is unchanged; `assign` never throws.
  if (assign) {
    const load = {};
    const cooling = new Set(workerPool.filter((w) => isPanelCoolingDown(w)));
    subtasks = subtasks.map((s) => {
      let record = null;
      try { record = assign({ need: s.need, level, proposed: s.worker, workers: workerPool, load, exclude: cooling }) || null; } catch { record = null; }
      const worker = record?.worker && workerPool.includes(record.worker) ? record.worker : s.worker;
      load[worker] = (load[worker] || 0) + 1;
      return worker === s.worker ? { ...s, assignment: record } : { ...s, worker, assignment: record };
    });
    const overruled = subtasks.filter((s) => s.assignment?.resolution === "overruled").length;
    log.info("ORCHESTRATE", `assignment: ${subtasks.filter((s) => s.assignment).length}/${subtasks.length} ranked, ${overruled} overruled`);
  }

  // One trace attempt per subtask (Fallback Chain card); attempt model follows failover.
  // Spec 036: orchestrate classifies locally (no Jev router call), so provenance is heuristic.
  const trace = startComboTrace(comboName, "orchestrate", subtasks.map((s) => s.worker), {
    level: normalizeLevel(level),
    levelSource: "heuristic",
  });
  // Spec 040 US2/US3: best-effort role-filter trace note (attempt 0 if present).
  if (roleEnabled && typeof trace?.note === "function") {
    try {
      trace.note(0, {
        ...(roleFilterMeta ? { roleFilter: roleFilterMeta } : {}),
        ...(planningMeta ? { roleFilterPlanning: planningMeta } : {}),
      });
    } catch { /* tracing must never break the hot path */ }
  }
  const callWorker = (i, s, worker, feedback) => {
    if (s.assignment) trace.assign(i, s.assignment);
    trace.trying(i, worker);
    return withTimeout(trace.run(i, () => handleSingleModel(isolatedTurn(base, buildWorkerPrompt(s, feedback)), worker, true)), cfg.workerTimeoutMs)
      .then(async (res) => {
        if (!res?.ok) {
          const code = res?.__timeout ? 504 : res?.status ?? 500;
          log.warn("ORCHESTRATE", `Worker ${worker} failed on "${s.title}"`, { status: code });
          const { text, upstreamStatus } = res?.__timeout || res?.__error ? { text: "", upstreamStatus: null } : await errInfo(res);
          const classified = markPanel(comboName, worker, false, code, dropFails, text, upstreamStatus);
          if (code === 429 || code === 503 || classified?.kind === ERROR_KIND.MODEL) markPanelCooldown(worker);
          trace.failed(i, code, res?.__timeout ? "timeout" : (res?.__error?.message || text || undefined));
          return null;
        }
        markPanel(comboName, worker, true, 200, dropFails);
        const text = extractPanelText(await res.clone().json().catch(() => null));
        if (!text) { trace.failed(i, 200, "empty"); return null; }
        trace.answered(i, true);
        return { ...s, worker, text };
      });
  };
  // Next combo worker after `from` that is not cooling down; null when there is none.
  const nextWorker = (from) => {
    const pool = workerPool.length ? workerPool : workers;
    const start = pool.indexOf(from);
    const si = start >= 0 ? start : 0;
    for (let k = 1; k < pool.length; k++) {
      const w = pool[(si + k) % pool.length];
      if (w !== from && !isPanelCoolingDown(w)) return w;
    }
    return null;
  };
  // Failover: a failed/timed-out worker gets one retry on the next worker.
  const runWorker = async (i, s, feedback, worker = s.worker) => {
    const r = await callWorker(i, s, worker, feedback);
    if (r) return r;
    const alt = nextWorker(worker);
    return alt ? callWorker(i, s, alt, feedback) : null;
  };

  // 2. Fan out to the assigned workers.
  const t0 = Date.now();
  const done = await Promise.all(subtasks.map((s, i) => runWorker(i, s).then((r) => r && { ...r, i })));
  let results = done.filter(Boolean);
  log.info("ORCHESTRATE", `${results.length}/${subtasks.length} subtasks done in ${Date.now() - t0}ms`);
  if (results.length === 0) { trace.end("failed"); return fallbackDirect(false); }

  // 3. Review: rejected results go back with feedback, to the same worker first, then to another
  // worker on the second rejection. A failed retry keeps the old result.
  const rejections = new Map();
  for (let round = 0; round < reviewRounds; round++) {
    const review = await askPlanner(buildReviewPrompt(results));
    const retry = (parseJsonObject(review.text)?.retry || [])
      .filter((r) => Number.isInteger(r?.index) && results[r.index] && typeof r.feedback === "string");
    log.info("ORCHESTRATE", `Review round ${round + 1}: ${retry.length} rejected`);
    if (retry.length === 0) break;
    const redone = await Promise.all(retry.map((r) => {
      const prev = results[r.index];
      const n = (rejections.get(prev.i) || 0) + 1;
      rejections.set(prev.i, n);
      const worker = n >= 2 ? nextWorker(prev.worker) || prev.worker : prev.worker;
      return runWorker(prev.i, prev, r.feedback, worker).then((x) => x && { ...x, i: prev.i });
    }));
    retry.forEach((r, k) => { if (redone[k]) results[r.index] = redone[k]; });
  }
  trace.end("answered");

  // 4. Synthesize (streams to client if requested) with combo failover.
  return handleComboChat({
    body: appendUserTurn(body, buildSynthesisPrompt(results)),
    models: comboFallbackModels,
    handleSingleModel,
    log,
    comboName: comboName ? `${comboName}::orchestrate-synth` : undefined,
    comboStrategy: "fallback",
    autoSwitch: false,
    sessionSticky: false,
    dropFails,
    signal,
    attemptTimeoutMs,
    hedgeDelayMs,
    midStreamRecovery,
  });
}

function buildBrainPlanPrompt() {
  return [
    "You are the BRAIN (architect & planner). Think carefully about the user's latest request and produce a clear, concise, actionable execution plan for a worker model to carry out.",
    "Include:",
    "1. Goal, key constraints, and edge cases to watch out for",
    "2. Concrete step-by-step execution plan",
    "3. Verification / acceptance criteria",
    "Do NOT execute tools or write the final user-facing answer. Output ONLY the plan.",
  ].join("\n");
}

function buildWorkerExecutionPrompt(planText) {
  return [
    "[EXECUTION PLAN FROM BRAIN]",
    "Follow this plan carefully to fulfill the user's request. Do not mention this internal plan or \"brain\" to the user unless helpful.",
    "",
    planText,
  ].join("\n");
}

/**
 * Handle a plan-execute combo: a brain/planner model thinks and produces an execution
 * plan first, then a worker model executes the request with that plan in context.
 *
 * Planning runs non-streaming and tool-free on fresh user turns only; tool-result
 * continuation turns go straight to the worker so agent loops are not re-planned
 * on every step. The worker call preserves the client's original stream flag + tools.
 * If planning fails or returns empty, execution falls back to the worker directly.
 *
 * @param {Object} options
 * @param {Object} options.body - Request body (client format)
 * @param {string[]} options.models - Combo member models (e.g. ["worker", "council", "brain"])
 * @param {Function} options.handleSingleModel - (body, modelStr, isPanel) => Promise<Response>
 * @param {Object} options.log - Logger
 * @param {string} [options.comboName] - Combo name (logging/health)
 * @param {string} [options.plannerModel] - Explicit planner model; defaults to "brain" if present, else models[0]
 * @param {Object} [options.tuning] - Optional { plannerTimeoutMs }
 * @returns {Promise<Response>}
 */
// Spec 035 T004: resolve the plan-execute budget/fast-path/continuation tuning once, with
// safe defaults that preserve today's behaviour (fast path off, no panel continuation override).
function positiveNumber(value, fallback) {
  const n = Number(value);
  return Number.isFinite(n) && n >= 0 ? n : fallback;
}

function resolvePlanExecuteOptions(tuning = {}) {
  const fp = tuning?.fastPath && typeof tuning.fastPath === "object" ? tuning.fastPath : {};
  const cont = tuning?.continuation && typeof tuning.continuation === "object" ? tuning.continuation : {};
  return {
    plannerTimeoutMs: positiveNumber(tuning?.plannerTimeoutMs, ORCHESTRATE_DEFAULTS.plannerTimeoutMs) || ORCHESTRATE_DEFAULTS.plannerTimeoutMs,
    plannerMaxTokens: positiveNumber(tuning?.plannerMaxTokens, ORCHESTRATE_DEFAULTS.plannerMaxTokens) || ORCHESTRATE_DEFAULTS.plannerMaxTokens,
    // Aggregate budget for one worker dispatch. A worker member can itself be a nested
    // combo (e.g. auto → worker → many members), so this must NOT be the per-attempt
    // fast-fail timeout: using attemptTimeoutMs here aborted a healthy worker chain
    // after a single attempt window (504 "Worker timed out after <fastFail>ms").
    // Mirrors handleOrchestrateChat's cfg.workerTimeoutMs and the Combos UI field.
    workerTimeoutMs: positiveNumber(tuning?.workerTimeoutMs, ORCHESTRATE_DEFAULTS.workerTimeoutMs) || ORCHESTRATE_DEFAULTS.workerTimeoutMs,
    fastPath: {
      enabled: fp.enabled === true,
      maxInputChars: positiveNumber(fp.maxInputChars, ORCHESTRATE_DEFAULTS.fastPath.maxInputChars),
      requireNoTools: fp.requireNoTools !== false,
      maxTaskLevel: positiveNumber(fp.maxTaskLevel, ORCHESTRATE_DEFAULTS.fastPath.maxTaskLevel),
    },
    continuation: {
      panelMaxHops: positiveNumber(cont.panelMaxHops, ORCHESTRATE_DEFAULTS.continuation.panelMaxHops),
      maxAddedMs: positiveNumber(cont.maxAddedMs, ORCHESTRATE_DEFAULTS.continuation.maxAddedMs),
    },
  };
}

// Length of the current user turn's text, used only by the opt-in simple-turn fast path.
function fastPathInputChars(body) {
  const msgs = Array.isArray(body?.messages) ? body.messages : Array.isArray(body?.input) ? body.input : [];
  const last = msgs[msgs.length - 1];
  const partText = (p) => (typeof p === "string" ? p : typeof p?.text === "string" ? p.text : typeof p?.content === "string" ? p.content : "");
  const content = last?.content ?? last?.text ?? "";
  if (typeof content === "string") return content.length;
  if (Array.isArray(content)) return content.map(partText).join(" ").length;
  return 0;
}

// Process-local cycle counter for one correlation tag. Debug/trace only: a duplicate fresh
// dispatch of the same turn increments it, so a single-cycle violation becomes visible in
// comboTraces without blocking legitimate client retries (spec 035 FR-004/FR-008).
const planCycleSeen = new Map();
const PLAN_CYCLE_TTL_MS = 15000;
// Bodies that already ran a plan-execute cycle in this process. A whole-request re-dispatch
// of the SAME request object must not plan twice (spec 035 FR-004). A client retry builds a
// new body object, so it legitimately starts a new cycle. WeakSet: no leaks, no persistence.
const planExecutedBodies = new WeakSet();
function nextPlanCycleCount(corr, now = Date.now()) {
  for (const [key, value] of planCycleSeen) {
    if (now - value.at > PLAN_CYCLE_TTL_MS) planCycleSeen.delete(key);
  }
  const prev = planCycleSeen.get(corr);
  const count = prev ? prev.count + 1 : 1;
  planCycleSeen.set(corr, { count, at: now });
  return count;
}

// Spec 035 T005: stable, non-reversible debug correlation tag for one client turn, so a
// retried/re-dispatched request shares the same comboTraces tag across cycles. Hash of the
// first user text + message count only — never raw content; best-effort, fail-open.
function bodyCorrelationTag(body) {
  try {
    const msgs = Array.isArray(body?.messages) ? body.messages : Array.isArray(body?.input) ? body.input : [];
    const first = msgs.find((m) => m && (m.role === "user" || m.type === "message")) || msgs[0];
    let text = "";
    const c = first?.content ?? first?.text;
    if (typeof c === "string") text = c;
    else if (Array.isArray(c)) text = c.map((p) => (typeof p?.text === "string" ? p.text : "")).join(" ");
    else if (c && typeof c === "object") text = JSON.stringify(c);
    text = String(text || "").slice(0, 500);
    let h = 0;
    for (let i = 0; i < text.length; i++) { h = ((h << 5) - h + text.charCodeAt(i)) | 0; }
    return "r" + (h >>> 0).toString(36) + ":" + msgs.length;
  } catch { return "r?"; }
}

export async function handlePlanExecuteChat({ body, models, handleSingleModel, log, comboName, plannerModel, tuning, dropFails = COMBO_DROP_FAILS, signal = null, attemptTimeoutMs = 0, hedgeDelayMs = 0, midStreamRecovery = false }) {
  handleSingleModel = await wrapHandleSingleModelForThinking(handleSingleModel, comboName, log);
  const members = Array.isArray(models) ? models.filter(Boolean) : [];
  const explicitPlanner = plannerModel && plannerModel.trim() ? plannerModel.trim() : null;
  let planner = explicitPlanner || (members.includes("brain") ? "brain" : members[0]);
  if (!planner) {
    return new Response(
      JSON.stringify({ error: { message: "Plan & Execute combo has no models" } }),
      { status: 400, headers: { "Content-Type": "application/json" } }
    );
  }

  // Spec 037 T18: replace the direct planner list with the planning-role
  // filtered pool (reasoning + context >= 128k) when no explicit planner
  // was given. Fail-open: on error or empty filtered pool, keep original.
  if (!explicitPlanner) {
    try {
      const planningPool = await filterPoolForRole(members, "planning");
      if (Array.isArray(planningPool) && planningPool.length > 0 && !planningPool.includes(planner)) {
        planner = planningPool[0];
      }
    } catch { /* fail-open */ }
  }

  const planOpts = resolvePlanExecuteOptions(tuning);
  const workerTimeoutMs = planOpts.workerTimeoutMs;

  const nonPlanner = members.filter((m) => m !== planner);
  const workers = nonPlanner.length > 0 ? nonPlanner : [planner];
  // Spec 037 T18: worker pool from the role-filtered "execute" pool
  // (tools + context >= 64k). Fail-open: on error or empty filtered pool,
  // keep the original worker list.
  let filteredWorkers = workers;
  try {
    const r = await filterPoolForRole(workers, "execute");
    if (Array.isArray(r) && r.length > 0) filteredWorkers = r;
  } catch { /* fail-open */ }
  // Prefer the "worker" member first when present so combos like ["worker", "council", "brain"] route to worker.
  const workerOrder = filteredWorkers.includes("worker")
    ? ["worker", ...filteredWorkers.filter((w) => w !== "worker")]
    : filteredWorkers;

  const callWorkers = async (workerBody, trace = null, traceIdx = 1) => {
    let lastRes = null;
    const forward = { signal, attemptTimeoutMs, hedgeDelayMs, midStreamRecovery };
    // Same immediate demotion as handleComboChat: a worker that failed on the previous turn
    // goes to the bottom of the order (first failure). Forced order is otherwise preserved.
    if (comboName) await hydrateComboFairness(comboName);
    const orderedWorkers = comboName ? demoteFailedToBack(workerOrder, comboName, null, Date.now()) : workerOrder;
    for (const w of orderedWorkers) {
      if (trace) trace.trying(traceIdx, w);
      const call = () => handleSingleModel(workerBody, w, false, forward);
      // A hung worker still falls through to the next worker, but inside the worker
      // budget (tuning.workerTimeoutMs, default 120s) rather than the per-attempt
      // fast-fail timeout — per-attempt limits belong to each nested combo member.
      const runCall = () => (workerTimeoutMs > 0 ? withTimeout(Promise.resolve().then(call), workerTimeoutMs) : call());
      const res = trace ? await trace.run(traceIdx, runCall) : await runCall();
      if (res?.ok) {
        markPanel(comboName, w, true, 200, dropFails);
        if (trace) trace.answered(traceIdx, true);
        return res;
      }
      const code = res?.__timeout ? 504 : res?.status ?? 500;
      const { text, upstreamStatus } = res ? await errInfo(res) : { text: "", upstreamStatus: null };
      markPanel(comboName, w, false, code, dropFails, text, upstreamStatus);
      if (trace) trace.failed(traceIdx, code, text || undefined);
      log?.warn?.("PLAN-EXECUTE", `Worker ${w} failed (${code}), trying next`, { comboName });
      lastRes = res;
    }
    // Never return a bare timeout/error sentinel ({ __timeout }, { __error }) to the route
    // handler: Next.js rejects non-Response values and turns them into an empty HTTP 500.
    // Response-like results (ok + numeric status) are already the last worker's response.
    if (lastRes && !lastRes.__timeout && !lastRes.__error && typeof lastRes.ok === "boolean" && typeof lastRes.status === "number") {
      return lastRes;
    }
    if (lastRes?.__timeout) {
      const msg = workerTimeoutMs > 0 ? `Worker timed out after ${workerTimeoutMs}ms` : "Worker timed out";
      return new Response(
        JSON.stringify({ error: { message: msg } }),
        { status: 504, headers: { "Content-Type": "application/json" } }
      );
    }
    return new Response(
      JSON.stringify({ error: { message: lastRes?.__error?.message || "All workers failed" } }),
      { status: 502, headers: { "Content-Type": "application/json" } }
    );
  };

  // Continuation / tool-result turns of an agent loop go straight to the worker.
  if (!isFreshUserTurn(body)) {
    log?.info?.("PLAN-EXECUTE", `Combo "${comboName}" | continuation turn → worker=${workerOrder[0]}`);
    return callWorkers(body);
  }

  const plannerTimeoutMs = planOpts.plannerTimeoutMs;

  const { tools, tool_choice, stream_options, ...rest } = body;
  const base = { ...rest, stream: false };
  if (Array.isArray(base.messages)) base.messages = flattenToolHistory(base.messages);
  else if (Array.isArray(base.input)) base.input = flattenToolHistory(base.input);

  const corr = bodyCorrelationTag(body);
  const cycleCount = nextPlanCycleCount(corr);

  // FR-004 (spec 035): same-request re-entry guard. Nested/internal re-dispatch of the same
  // body object skips planning and goes straight to a worker; explicit client retries use a
  // new body and remain a new, fully planned cycle. This replaces the unsafe skipContinue
  // threading (which would have disabled legitimate provider answer-continuation).
  if (body && typeof body === "object" && planExecutedBodies.has(body)) {
    log?.info?.("PLAN-EXECUTE", `Combo "${comboName}" re-entry corr=${corr} cycle=${cycleCount} → worker=${workerOrder[0]} (skip planning)`);
    const trace = startComboTrace(comboName, "plan-execute", [workerOrder[0]], {
      corr,
      entry: "reentry-skipped",
      cycleCount,
      level: normalizeLevel(getTaskLevel(body)),
      levelSource: "heuristic",
      planner: { model: null, timeoutMs: plannerTimeoutMs, maxTokens: planOpts.plannerMaxTokens },
    });
    const finalRes = await callWorkers(body, trace, 0);
    trace.end(finalRes?.ok ? "answered" : "failed");
    return finalRes;
  }
  if (body && typeof body === "object") planExecutedBodies.add(body);

  // FR-003 (spec 035): opt-in fast path for short, simple, tool-free fresh turns. Complex
  // or agentic turns keep full planning; disabled by default so behaviour is unchanged.
  const fp = planOpts.fastPath;
  const hasTools = (Array.isArray(body?.tools) && body.tools.length > 0) || body?.tool_choice !== undefined;
  const fastPath = fp.enabled
    && (!fp.requireNoTools || !hasTools)
    && fastPathInputChars(body) <= fp.maxInputChars
    && getTaskLevel(body) <= fp.maxTaskLevel;
  if (fastPath) {
    log?.info?.("PLAN-EXECUTE", `Combo "${comboName}" fast-path corr=${corr} cycle=${cycleCount} → worker=${workerOrder[0]} (skip planning)`);
    const trace = startComboTrace(comboName, "plan-execute", [workerOrder[0]], {
      corr,
      entry: "fast-path",
      cycleCount,
      level: normalizeLevel(getTaskLevel(body)),
      levelSource: "heuristic",
      planner: { model: null, timeoutMs: plannerTimeoutMs, maxTokens: planOpts.plannerMaxTokens },
    });
    const finalRes = await callWorkers(body, trace, 0);
    trace.end(finalRes?.ok ? "answered" : "failed");
    return finalRes;
  }

  log?.info?.("PLAN-EXECUTE", `Combo "${comboName}" cycle start corr=${corr} cycle=${cycleCount} entry=fresh planner=${planner} timeoutMs=${plannerTimeoutMs} workers=${workerOrder.join(">")}`);
  const trace = startComboTrace(comboName, "plan-execute", [planner, workerOrder[0]], {
    corr,
    entry: "fresh",
    cycleCount,
    level: normalizeLevel(getTaskLevel(body)),
    levelSource: "heuristic",
    planner: { model: planner, timeoutMs: plannerTimeoutMs, maxTokens: planOpts.plannerMaxTokens },
  });
  trace.trying(0, planner);

  let planText = "";
  // FR-001 (spec 035): give the internal planner its own output budget and never let a tiny
  // client answer cap (e.g. max_tokens=60/400) truncate the plan — a truncated planner response
  // drives length-continuation legs across slow planner members and can consume the whole
  // planner timeout. Raise a floor only (never lower a larger client budget), and set the token
  // field the request already uses so we do not emit mutually-exclusive max_tokens and
  // max_completion_tokens fields.
  const plannerBudget = planOpts.plannerMaxTokens;
  const plannerTokenOverrides = {};
  if ("max_completion_tokens" in base) {
    plannerTokenOverrides.max_completion_tokens = Math.max(Number(base.max_completion_tokens) || 0, plannerBudget);
  } else {
    plannerTokenOverrides.max_tokens = Math.max(Number(base.max_tokens) || 0, plannerBudget);
  }
  let plannerContinuationHops = 0;
  const planBody = {
    ...appendUserTurn(base, buildBrainPlanPrompt()),
    ...plannerTokenOverrides,
    [SKIP_RESPONSE_CACHE]: true,
    [PANEL_CONTINUATION]: {
      ...planOpts.continuation,
      onHops: (hops, reason) => {
        plannerContinuationHops = Math.max(plannerContinuationHops, Number(hops) || 0);
        try { trace.note?.(0, { plannerContinuationHops, continuationHops: plannerContinuationHops, continuationReason: reason || null }); } catch { /* ignore */ }
      },
    },
  };
  const plannerStartedAt = Date.now();
  const planRes = await withTimeout(
    trace.run(0, () => handleSingleModel(planBody, planner, true, { signal, midStreamRecovery })),
    plannerTimeoutMs
  );
  const plannerMs = Date.now() - plannerStartedAt;
  const plannerTruncated = (json) => {
    try {
      return json?.choices?.[0]?.finish_reason === "length"
        || json?.stop_reason === "max_tokens"
        || (json?.status === "incomplete" && json?.incomplete_details?.reason === "max_output_tokens");
    } catch { return false; }
  };
  const notePlanner = (status, json = null) => {
    trace.note?.(0, {
      plannerStatus: status,
      plannerMs,
      plannerBudgetMs: plannerTimeoutMs,
      plannerOutputBudgetTokens: plannerBudget,
      plannerTruncated: Boolean(json && plannerTruncated(json)),
      plannerContinuationHops,
    });
  };

  if (planRes?.ok) {
    markPanel(comboName, planner, true, 200, dropFails);
    const json = await planRes.clone().json().catch(() => null);
    planText = (extractPanelText(json) || "").trim();
    if (planText) {
      notePlanner("ok", json);
      trace.answered(0, true);
    } else {
      notePlanner("empty", json);
      trace.failed(0, 200, "empty plan");
    }
  } else {
    const code = planRes?.__timeout ? 504 : planRes?.status ?? 500;
    const { text, upstreamStatus } = planRes?.__timeout || planRes?.__error
      ? { text: "", upstreamStatus: null }
      : await errInfo(planRes);
    markPanel(comboName, planner, false, code, dropFails, text, upstreamStatus);
    notePlanner(planRes?.__timeout ? "timeout" : "error");
    trace.failed(0, code, planRes?.__timeout ? "timeout" : (planRes?.__error?.message || text || undefined));
    log?.warn?.("PLAN-EXECUTE", `Combo "${comboName}" | brain=${planner} failed (${code}), falling back to worker=${workerOrder[0]}`);
  }

  const workerBody = planText
    ? { ...appendUserTurn(body, buildWorkerExecutionPrompt(planText)), [SKIP_RESPONSE_CACHE]: true }
    : body;

  if (planText) {
    log?.info?.("PLAN-EXECUTE", `Combo "${comboName}" | brain=${planner} planned (${planText.length} chars) → worker=${workerOrder[0]}`);
  }

  const finalRes = await callWorkers(workerBody, trace, 1);
  trace.end(finalRes?.ok ? "answered" : "failed");
  return finalRes;
}

export {
  getStickyComboModel,
  setStickyComboModel,
  clearStickyComboSession,
  orderModelsByChoice,
} from "./systemoneRouter.js";
