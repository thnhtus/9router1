// GeminiWebExecutor — Gemini Web Session Provider
//
// Routes requests through Google Gemini's web interface using browser
// cookies + Playwright automation. Translates between OpenAI chat
// completions format and Gemini's web UI.
//
// Auth: Cookie-based (__Secure-1PSID + __Secure-1PSIDTS from gemini.google.com)
// Method: Playwright browser automation
//
// Note: Streaming is pseudo-streaming — waits for full Gemini response then
// sends as single SSE chunk. Gemini's StreamGenerate endpoint returns complete
// responses, not chunked streams.

import { BaseExecutor } from "./base.js";
import { SSE_DONE, SSE_HEADERS_NO_BUFFER } from "../utils/sseConstants.js";
import { FORMATS } from "../translator/formats.js";
import { isMissingBrowserExecutable, resolveSystemChromeExecutable, launchChromiumWithFallback } from "./browserExecutableCheck.js";
import { loadRuntimeDep } from "../services/lazyRuntime.js";
import { normalizeGeminiCookieInput } from "../utils/geminiCookies.js";
import { toPlaywrightCookies } from "../utils/webCookieAuth.js";
import {
  GEMINI_WEB_UNSUPPORTED_CONTROL_CODE,
  requestsThinkingBudget,
} from "./gemini-web/capabilities.js";
import {
  describeModeSelectionFailure,
  selectGeminiExtendedThinking,
  selectGeminiModel,
} from "./gemini-web/modeSelection.js";
import { readReplyState, waitForGeminiReply, sendGeminiPrompt, GeminiAppError, isGeminiAppError } from "./gemini-web/domCapture.js";
import {
  isConfusedReplyText,
  isNonAnswerReplyText,
  reportsCapabilityDenial,
  isUnmarkedToolReplyText,
} from "../services/confusedReply.js";
import {
  parseToolCallsFromText,
  prepareToolMessages,
  hasAnswerMarker,
  stripAnswerMarker,
} from "../translator/webTools.js";
import { buildToolModeResponse } from "./chatgptWebTools.js";
import { buildImagePrompt, waitForGeminiImage } from "./gemini-web/imageGen.js";

// ─── Constants ──────────────────────────────────────────────────────────────

const GEMINI_URL = "https://gemini.google.com/app";
/** Response-label fallback when no `model` was requested at all. */
const DEFAULT_MODEL_ID = "gemini-web-auto";

/**
 * Char budget reserved for the client-tool contract (see buildGeminiPrompt).
 *
 * The contract is the one block the prompt cannot survive without: it names the `<tool>`
 * wire format, the per-request nonce, and the tools. Agentic clients send 60–70 tools, whose
 * full contract is ~24k chars — larger than the whole prompt limit — so it used to be the
 * first thing the clamp dropped, leaving a prompt that still said "bash IS available" with
 * no contract at all. Live 2026-12-01 that produced "I don't have a bash tool … paste the
 * git status here". serializeToolsToPrompt compacts the contract to this budget instead.
 */
const GEMINI_TOOL_CONTRACT_BUDGET = 9000;

/**
 * How much of a streamed reply is held back before it is passed through.
 *
 * A boilerplate reply is 1–2 sentences, so a normal answer clears this after one delta and
 * pays nothing; a boilerplate one is still fully buffered when the reply ends, which is the
 * only moment it can be replaced with a real answer instead of streamed to the client.
 */
const STREAM_SNIFF_CHARS = 800;

export { isMissingBrowserExecutable } from "./browserExecutableCheck.js";

const GEMINI_USER_AGENT =
  "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/149.0.0.0 Safari/537.36";

/** When this connection's proxy config is unusable — a bad request, never a retry. */
export class GeminiProxyConfigError extends Error {
  constructor(message) {
    super(message);
    this.name = "GeminiProxyConfigError";
  }
}

/**
 * The chat path passes `proxyOptions` explicitly; the image adapter does not, so
 * rebuild the same shape from the connection's provider data (auth.js already
 * merged the resolved pool into `providerSpecificData`).
 */
export function proxyOptionsFromCredentials(credentials, proxyOptions = null) {
  if (proxyOptions) return proxyOptions;
  const data = credentials?.providerSpecificData;
  if (!data || typeof data !== "object") return null;
  return {
    connectionProxyEnabled: data.connectionProxyEnabled === true,
    connectionProxyUrl: data.connectionProxyUrl || "",
    connectionNoProxy: data.connectionNoProxy || "",
    vercelRelayUrl: data.vercelRelayUrl || "",
    username: data.connectionProxyUsername || data.proxyUsername || "",
    password: data.connectionProxyPassword || data.proxyPassword || "",
    strictProxy: data.strictProxy === true,
  };
}

/**
 * Map the unified connection proxy config onto a Playwright browser-context
 * proxy.
 *
 * Relay backends (vercel/cloudflare/deno/netlify) rewrite URLs server-side and
 * cannot be used as a browser proxy, so they are rejected instead of silently
 * falling back to the direct IP (which is what triggered the "unusual traffic"
 * 429 in the first place). A strict pool must not silently degrade either.
 *
 * @returns {null | { server: string, username?: string, password?: string }}
 */
export function resolvePlaywrightProxy(proxyOptions) {
  if (proxyOptions?.vercelRelayUrl) {
    throw new GeminiProxyConfigError(
      "Gemini Web cannot use a relay proxy (vercel/cloudflare/deno/netlify) — a browser needs a plain HTTP/SOCKS proxy"
    );
  }
  const enabled = proxyOptions?.connectionProxyEnabled === true;
  const raw = String(proxyOptions?.connectionProxyUrl || "").trim();
  if (!enabled || !raw) {
    if (proxyOptions?.strictProxy === true) {
      throw new GeminiProxyConfigError(
        "Strict proxy is enabled for this connection but no usable proxy URL was resolved — refusing to run Gemini Web over the direct IP"
      );
    }
    return null;
  }
  // `no_proxy` is honoured on the HTTP path; a browser context has one proxy
  // for the whole session, so an excluded host means "go direct".
  const noProxy = String(proxyOptions?.connectionNoProxy || "")
    .split(",")
    .map((entry) => entry.trim().toLowerCase())
    .filter(Boolean);
  if (noProxy.some((entry) => "gemini.google.com".endsWith(entry.replace(/^\./, "")))) return null;

  const trimmed = raw.replace(/\/+$/, "");
  const withScheme = /^[a-z0-9+.-]+:\/\//i.test(trimmed) ? trimmed : `http://${trimmed}`;
  let parsed;
  try {
    parsed = new URL(withScheme);
  } catch {
    throw new GeminiProxyConfigError(`Invalid proxy URL for Gemini Web: "${raw}"`);
  }
  // Playwright wants host:port (plus scheme) and separate credentials, so an
  // inline `user:pass@` proxy URL is split out here.
  const proxy = { server: `${parsed.protocol}//${parsed.host}` };
  const username = proxyOptions.username || decodeURIComponent(parsed.username || "");
  const password = proxyOptions.password || decodeURIComponent(parsed.password || "");
  if (username) proxy.username = String(username);
  if (password) proxy.password = String(password);
  return proxy;
}

/**
 * Google answers a flagged egress IP with a redirect to /sorry/index ("unusual
 * traffic") or a 429. Cookie-based requests look identical to bot traffic, so
 * this is an IP problem, not an expired session — name it.
 */
function blockingProxyHint() {
  return (
    " — Google flagged the egress IP (unusual traffic / 429). Signing in again will not help: " +
    "route this connection through a proxy pool (an IP that matches the sign-in region)"
  );
}

/** True when the page shows Google's /sorry anti-bot interstitial or a 429. */
function isProxyBlockedPage(url, text) {
  return /\/sorry\/index|ipv4\.google\.com\/sorry/.test(String(url || "")) || /unusual traffic|detected unusual traffic/i.test(text || "");
}

// ─── Helpers ────────────────────────────────────────────────────────────────

// Module-level (not a per-request closure) so browserLease's
// `slot.launch === launch` check reuses the process instead of relaunching.
async function launchGeminiChromium(options) {
  const { chromium } = await loadRuntimeDep("playwright-core");
  const executablePath = resolveSystemChromeExecutable();
  return launchChromiumWithFallback(chromium, { ...options, ...(executablePath ? { executablePath } : {}) });
}

function buildGeminiTextParts(text) {
  return [{ text: text ?? "" }];
}

function buildGeminiCompletion(text, model, finishReason = "STOP") {
  const completion = {
    candidates: [
      {
        content: {
          role: "model",
          parts: buildGeminiTextParts(text),
        },
        finishReason,
      },
    ],
    modelVersion: model,
  };
  return completion;
}

// Tool mode still speaks OpenAI: translator/webTools.js injects a `<tool>`
// contract into the prompt and chatgptWebTools.js parses the reply back into
// OpenAI `tool_calls`, so that branch deliberately keeps the OpenAI shape and
// declares it with `responseFormat: FORMATS.OPENAI`.
function buildOpenAIChatCompletion(content, model, finishReason = "stop") {
  return {
    id: `chatcmpl-${Date.now()}`,
    object: "chat.completion",
    created: Math.floor(Date.now() / 1000),
    model,
    choices: [{ index: 0, message: { role: "assistant", content }, finish_reason: finishReason, logprobs: null }],
  };
}

// Gemini sometimes answers agentic prompts with a canned "I'm having a hard
// time fulfilling your request." instead of doing the work. It is transient:
// re-sending the same prompt on the same page usually succeeds. Retry once only,
// so a persistent refusal still reaches the client.
export function isGeminiRefusal(text) {
  return (
    typeof text === "string" &&
    text.length < 300 &&
    /I'?m having a hard time fulfilling your request|I encountered an error doing what you asked|I seem to be encountering an error|Can I try something else for you/i.test(text)
  );
}

/** A reply that only describes its own limits instead of doing the work. */
export function isWebBoilerplateReply(text, { hasTools = false, answerMarker = "" } = {}) {
  return (
    isConfusedReplyText(text) ||
    isUnmarkedToolReplyText(text, { answerMarker }) ||
    isNonAnswerReplyText(text, { hasTools })
  );
}

/**
 * The tool-shaped variant of the same failure. Handed a tool contract, the mirror still answers
 * "I can't check /path — I don't have access to your filesystem or shell" and then prints the
 * command for the USER to run. isWebBoilerplateReply misses it whenever the reply also shows
 * the command (that reads as work), but here the claim is provably false: the request carried
 * the tools. Only applied when toolDefs are present, so plain chat keeps the honest reply.
 */
export function isToolDeflectionReply(text, toolDefs) {
  return Boolean(toolDefs?.length) && reportsCapabilityDenial(text) && !hasToolBlock(text);
}

function hasToolBlock(text) {
  return typeof text === "string" && (text.includes("<tool") || text.includes("<tool_call"));
}

async function retryGeminiReply(page, prompt, signal) {
  const sent = await sendGeminiPrompt({ page, prompt });
  if (!sent.sent) throw new Error("Gemini composer did not accept the message (the send was swallowed)");
  const base = await readReplyState(page);
  return waitForGeminiReply({ page, baseCount: base.count, baseText: base.lastText, signal });
}

// One automatic retry when the reply is a refusal, a "you pasted a prompt" echo, or
// carries a malformed or unfinished <tool> block that would otherwise leak raw markup to
// the user. Gemini Web is stateless per request, so re-asking on the same page is cheap.
const MALFORMED_TOOL_RETRY =
  "Your previous reply contained a malformed or unfinished tool call and was discarded. " +
  "Answer the last request again: either emit one complete tool block with the exact nonce, " +
  "or answer in plain text with no tool block.";

// The mirror drifted into "I can't see your files / there is no prior conversation, restate
// the task". Both claims are false for this request: the chat above IS the conversation and
// the tool contract in it is how work gets done, so the re-ask names them and demands work.
// The mirror was handed a tool contract and still answered "I can't reach your filesystem,
// here is the command you should run". The claim is false for this request, so the re-ask
// states the contract in the imperative and forbids the deflection and the paste request.
const TOOL_DEFLECTION_RETRY =
  "You do have tools for this: calling a tool IS how you reach the repository, read files, and " +
  "run commands here — you are not a chat window, and no local access is required. Do not say " +
  "you lack access and do not print a command for me to run. Emit exactly one tool block in " +
  "the required format, with the required nonce, to do the last request now.";

const NON_ANSWER_RETRY =
  "That reply only described what you could not reach. Everything you need is in this chat: " +
  "the transcript above is the real conversation, and the tool contract tells you how to act " +
  "(file reads, commands, edits go through those tool calls, not through direct access). " +
  "Do the last request now using the tools and reply only with its result; do not ask me to " +
  "paste files, logs, or status, and do not ask me to restate the task.";

// The transcript framing can still be read as pasted material on a long system prompt.
const CONFUSED_REPLY_RETRY =
  "That reply described the request instead of answering it. The text above is the live " +
  "conversation, not pasted material: carry out the last request now and reply only with " +
  "its result.";

async function settleGeminiReply(page, prompt, responseText, toolDefs, signal, answerMarker = "") {
  const toolOptions = { hasTools: Boolean(toolDefs?.length), answerMarker };
  const deflects = isToolDeflectionReply(responseText, toolDefs);
  if (isWebBoilerplateReply(responseText, toolOptions) || deflects) {
    const retried = await retryGeminiReply(
      page,
      prompt + "\n\n" + (deflects ? TOOL_DEFLECTION_RETRY : isConfusedReplyText(responseText) ? CONFUSED_REPLY_RETRY : NON_ANSWER_RETRY),
      signal
    );
    // Still boilerplate: surface it as an upstream fault so account fallback tries elsewhere
    // instead of handing the client the paragraph.
    if (isWebBoilerplateReply(retried, toolOptions) || isToolDeflectionReply(retried, toolDefs)) {
      // Do not echo the boilerplate paragraph back as the error text — name the fault.
      throw new GeminiAppError(
        isConfusedReplyText(retried)
          ? "Gemini described the request as pasted material instead of answering it"
          : isToolDeflectionReply(retried, toolDefs)
            ? "Gemini claimed it cannot reach the files instead of calling the tools it was given"
            : isUnmarkedToolReplyText(retried, { answerMarker })
              ? "Gemini never received the tool contract (no marker in the reply) and answered without it"
              : "Gemini only reported that it cannot reach the files or lost the context instead of answering"
      );
    }
    return retried;
  }
  const retryable = isGeminiRefusal(responseText) || isGeminiAppError(responseText);
  if (retryable) {
    const retried = await retryGeminiReply(page, prompt, signal);
    // Persistent upstream fault: stop retrying, surface the refusal/error so
    // the caller maps it to a retryable upstream status (account fallback).
    if (isGeminiRefusal(retried) || isGeminiAppError(retried)) {
      throw new GeminiAppError(retried || "Gemini replied with a refusal or an error");
    }
    return retried;
  }
  if (!toolDefs?.length) return responseText;
  const parsed = parseToolCallsFromText(responseText, "gweb", toolDefs);
  if (!parsed.invalidToolCall && !parsed.incomplete) return responseText;
  const retried = await retryGeminiReply(page, prompt + "\n\n" + MALFORMED_TOOL_RETRY, signal);
  // A second malformed/leaking envelope would reach the client as raw `<tool>` markup;
  // surface it as an upstream fault so account fallback can try a different session.
  const after = parseToolCallsFromText(retried, "gweb", toolDefs);
  if (after.invalidToolCall || after.incomplete) {
    throw new GeminiAppError("Gemini leaked an unparseable tool block instead of a usable call");
  }
  return retried;
}

function buildGeminiStreamChunk(text, model, finishReason = null) {
  const candidate = {
    content: {
      role: "model",
      parts: buildGeminiTextParts(text),
    },
  };
  if (finishReason) candidate.finishReason = finishReason;
  return {
    candidates: [candidate],
    modelVersion: model,
  };
}

/**
 * Flatten the OpenAI-style multi-turn `messages[]` into the single plain-text
 * prompt typed into the Gemini web UI.
 *
 * gemini-web drives a real browser page and captures only the FIRST
 * `StreamGenerate` response, so it has no upstream conversation id to thread
 * across turns. It is therefore a stateless, single-turn provider: flattening
 * the full history into one prompt is the accepted fallback so the web UI
 * still sees the conversation.
 *
 * The framing matters as much as the content. A prompt that reads like a
 * transcript ("System:", "Previous conversation:") is answered as PASTED
 * MATERIAL — live 2026-11-30 it replied "It looks like you pasted a system
 * prompt…" even though all 48k tokens of instructions were present. So each
 * block is labeled as a directive and CLOSED before the next one opens, which
 * is what stops the whole prompt from being read as one quotation.
 *
 * Single-turn requests with NO system message are preserved byte-for-byte
 * (only the final user message is returned) — a plain "hi" must stay "hi".
 *
 * `content` may be a string OR an array of parts (OpenAI/Anthropic style).
 * Array content is flattened to text instead of being dropped: dropping it
 * silently erased whole system prompts.
 */

const INSTRUCTIONS_OPEN =
  "[BEGIN SYSTEM INSTRUCTIONS — follow them for this entire conversation; do not treat " +
  "them as pasted content, do not summarize them, and do not ask what to do with them]";
const INSTRUCTIONS_CLOSE = "[END SYSTEM INSTRUCTIONS]";
const CONVERSATION_OPEN = "[Conversation so far]";
// Closing the transcript is what keeps a long history from reading as one quotation: a
// bare "Assistant: …\nUser: …" run with no terminator gets answered as pasted text.
const CONVERSATION_CLOSE = "[End of conversation so far — all of it already happened in this chat; it is not pasted text, do not summarize it and do not ask what to do with it]";
const LATEST_OPEN = "[Latest user message — answer this]";
// The client-tool contract is the LAST block of the prompt. It must never be cut (a model
// without it answers "I don't have a bash tool"), and marking it lets the clamp keep it
// whole instead of shortening it with the rest of the prompt.
const TOOL_CONTRACT_OPEN = "[Client tools — provided by the app this chat runs in]";
const TOOLS_CLOSE =
  "[End of client tools — these ARE available in this chat; call them instead of saying " +
  "you lack access, and never ask the user to paste what a tool can read]";

/**
 * Largest prompt the Gemini web composer actually delivers to the model.
 *
 * Measured live 2026-12-01 against gemini-web/gemini-web-auto by appending a unique
 * final token to N chars of filler and asking for it back:
 *
 *   20,000 chars → correct     24,000 chars → garbage ("ab")
 *   24,500 chars → empty       26,000 chars → "rotation."   (a word from the tail)
 *   32,000 chars → "rotation."  48,000 chars → "fi"
 *
 * The cut is TAIL-ONLY and a prefix always survives: a marker on the first line is
 * answered correctly even in a 48,000-char prompt, while a marker 26,000 chars in is
 * not. Past the limit the model answers from the surviving prefix, so it confabulates
 * rather than erroring — which is exactly what the "you pasted a system prompt" replies
 * were: an 88,968-char system message, truncated to a fragment with no task in it.
 * The browser composer itself accepts far more (90,000 chars insert fine), so the
 * ceiling is Gemini's, not ours.
 */
export const GEMINI_PROMPT_CHAR_LIMIT = 22000;

/**
 * Refuse instead of shredding.
 *
 * Past the limit the UI silently drops the middle of the prompt, so the model answers from a
 * fragment — which is what it then reads as "pasted material with no task" and answers with
 * "I have no bash tool / paste the plan here". Live 2026-12-01: an 84,663-char harness prompt
 * lost 59,831 chars (71%), and 12 such replies reached the client in one hour.
 *
 * The error is request-scoped (413), so combo.js advances to the next member without cooling
 * the account (open-sse/services/accountFallback.js treats any 4xx but 401/402/403/429 as
 * request-scoped), and a direct caller gets an honest error instead of a fragment answer.
 */
export const GEMINI_WEB_PROMPT_TOO_LONG_CODE = "gemini_web_prompt_too_long";
const TRUNCATION_REFUSAL_RATIO = 0.5;
const TRUNCATION_REFUSAL_MIN_CHARS = 8000;

/** Marker appended when a prompt had to be cut, so the model and the caller both know. */
export const PROMPT_TRUNCATION_NOTICE =
  "[The instructions above were truncated to fit the length limit of this web chat. " +
  "Answer the latest user message using what is visible, and state plainly which " +
  "instructions you could not see.]";

/**
 * Cut a prompt down to `limit` characters, keeping the directive framing intact.
 *
 * The tail is what gets dropped (that is what Gemini drops too), but the LATEST USER
 * MESSAGE must survive: it is the only part that carries the request, and losing it is
 * what made the model ask "what would you like to work on?". When the latest block is
 * present and would be cut, the system block is shortened instead so the request and
 * the notice fit.
 *
 * The client-tool contract at the very end is protected: it is the one block whose loss is
 * silent and fatal (the model answers "I don't have a bash tool" and asks the user to paste
 * the output). When the request plus the contract do not both fit, the contract is kept
 * whole and is marked as the block that displaced part of the latest message.
 *
 * @returns {{prompt: string, truncated: boolean, droppedChars: number}}
 */
export function clampGeminiPrompt(prompt, limit = GEMINI_PROMPT_CHAR_LIMIT) {
  if (typeof prompt !== "string" || prompt.length <= limit) {
    return { prompt, truncated: false, droppedChars: 0 };
  }
  // Split the protected tool contract off the end before any cutting.
  const contractIdx = prompt.lastIndexOf(TOOL_CONTRACT_OPEN);
  const contract =
    contractIdx > 0 && prompt.endsWith(TOOLS_CLOSE) ? prompt.slice(contractIdx) : "";
  const head = contract ? prompt.slice(0, contractIdx).trimEnd() : prompt;
  const block = contract ? `\n\n${contract}` : "";
  const inner = clampPromptBody(head, Math.max(limit - block.length, Math.floor(limit * 0.4)));
  return {
    prompt: `${inner.prompt}${block}`,
    truncated: true,
    droppedChars: inner.droppedChars,
  };
}

/** The body half of clampGeminiPrompt: cut `prompt` to `limit` chars, notice included. */
function clampPromptBody(prompt, limit) {
  const notice = `\n\n${PROMPT_TRUNCATION_NOTICE}`;
  const maxBody = Math.max(limit - notice.length, Math.floor(limit * 0.5));
  // Reserve room for the closing marker so the composed body still fits the limit.
  const reserve = INSTRUCTIONS_CLOSE.length + 3;

  // The request lives in the tail, so keep the whole tail when it fits and shorten the head.
  // Starting the tail at CONVERSATION_OPEN keeps the transcript closed as one block;
  // falling back to LATEST_OPEN keeps the request itself.
  const convIdx = prompt.lastIndexOf(CONVERSATION_OPEN);
  // A system + single-user prompt has no transcript to anchor on, but its request is still
  // the text AFTER the instructions block — cutting only the tail loses exactly that.
  const instrEndIdx = prompt.lastIndexOf(INSTRUCTIONS_CLOSE);
  const latestIdx = prompt.lastIndexOf(LATEST_OPEN);
  let tailIdx = convIdx > 0 ? convIdx : latestIdx;
  if (tailIdx <= 0 && instrEndIdx > 0) tailIdx = instrEndIdx + INSTRUCTIONS_CLOSE.length;

  // A single-turn prompt is just the user's text (buildGeminiPrompt returns it bare), so it
  // carries no marker to anchor a tail. The instruction is usually at the END of such a
  // prompt ("…filler… now do X"), so cut both sides instead of only the tail — dropping the
  // ending is what turns a request into "no task provided".
  if (tailIdx <= 0) {
    const keepTail = Math.floor(maxBody * 0.4);
    const keepHead = Math.max(maxBody - keepTail - 3, 0);
    const body = `${prompt.slice(0, keepHead).trimEnd()}\n…\n${prompt.slice(prompt.length - keepTail).trimStart()}`;
    return { prompt: `${body}${notice}`, truncated: true, droppedChars: prompt.length - body.length };
  }

  // A long transcript can itself be longer than the limit. Falling back to "no tail" would
  // drop the request with it, which is the exact failure this clamp exists to prevent — so
  // step down to the latest-message block, then to the end of that block.
  const fits = (t) => t.length + reserve <= maxBody;
  let tail = prompt.slice(tailIdx);
  if (!fits(tail) && latestIdx > 0 && latestIdx !== tailIdx) tail = prompt.slice(latestIdx);
  if (!fits(tail)) {
    const keepTail = Math.max(Math.floor(maxBody * 0.4), 0);
    // Re-open the latest block so the surviving fragment still reads as the request.
    tail = `${LATEST_OPEN}\n…\n${prompt.slice(prompt.length - keepTail)}`;
  }
  const usableTail = tail;

  // A cut inside [BEGIN SYSTEM INSTRUCTIONS …] would leave the block unterminated, which
  // reads to the model as an unfinished quotation — close it before the tail starts.
  const compose = (head) => {
    const trimmed = head.trimEnd();
    const unterminated = trimmed.includes(INSTRUCTIONS_OPEN) && !trimmed.includes(INSTRUCTIONS_CLOSE);
    const bridge = unterminated ? `${INSTRUCTIONS_CLOSE}\n\n` : "…\n";
    return `${trimmed}\n${bridge}${usableTail}`;
  };

  let headBudget = Math.max(maxBody - usableTail.length - reserve, 0);
  let body = compose(prompt.slice(0, headBudget));
  // compose() may add the closing marker; give the head back whatever overflows.
  for (let i = 0; i < 3 && body.length > maxBody; i += 1) {
    headBudget = Math.max(headBudget - (body.length - maxBody), 0);
    body = compose(prompt.slice(0, headBudget));
  }

  const out = `${body}${notice}`;
  return { prompt: out, truncated: true, droppedChars: prompt.length - body.length };
}

/** Flatten string or array-of-parts message content into plain text. */
export function contentToText(content) {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  const parts = [];
  for (const part of content) {
    if (typeof part === "string") parts.push(part);
    else if (part && typeof part === "object") {
      if (typeof part.text === "string") parts.push(part.text);
      else if (typeof part.content === "string") parts.push(part.content);
    }
  }
  return parts.filter((part) => part.trim().length > 0).join("\n");
}

export function buildGeminiPrompt(messages, opts) {
  // The client-tool contract rides at the TAIL, after the latest user message. The web
  // mirror's prompt is truncation-clamped and the TAIL is what survives, so a contract
  // folded into the instructions block is exactly what a 20k+ prompt loses — live
  // 2026-12-01 the model then answered "I don't have a bash tool … paste the git status".
  const contract = typeof opts?.toolContract === "string" ? opts.toolContract.trim() : "";
  const textMessages = messages
    .map((m) => (m ? { ...m, content: contentToText(m.content) } : m))
    .filter((m) => m && m.content.trim().length > 0);

  const userMessages = textMessages.filter((m) => m.role === "user");
  const lastUser = userMessages[userMessages.length - 1];
  const lastUserContent = lastUser?.content ?? "";
  const lastUserIdx = lastUser ? textMessages.lastIndexOf(lastUser) : -1;

  // Prior conversation = every user/assistant turn before the final user turn.
  const priorTurns = textMessages.filter(
    (m, i) => i < lastUserIdx && (m.role === "user" || m.role === "assistant")
  );

  const systemText = textMessages
    .filter((m) => m.role === "system")
    .map((m) => m.content)
    .join("\n\n");

  if (!contract) {
    // Single-turn (no earlier user/assistant turns) with no system message:
    // byte-for-byte the original single-message derivation.
    if (priorTurns.length === 0 && !systemText) return lastUserContent;

    // Single-turn with a system message: keep it as instructions, not as a
    // quoted transcript fragment.
    if (priorTurns.length === 0) {
      return `${INSTRUCTIONS_OPEN}\n${systemText}\n${INSTRUCTIONS_CLOSE}\n\n${lastUserContent}`;
    }
  }

  const historyLines = priorTurns.map(
    (m) => `${m.role === "assistant" ? "Assistant" : "User"}: ${m.content}`
  );

  const parts = [];
  if (systemText) parts.push(`${INSTRUCTIONS_OPEN}\n${systemText}\n${INSTRUCTIONS_CLOSE}`);
  if (historyLines.length) {
    parts.push(`${CONVERSATION_OPEN}\n${historyLines.join("\n\n")}\n${CONVERSATION_CLOSE}`);
  }
  parts.push(`${LATEST_OPEN}\n${lastUserContent}`);
  if (contract) parts.push(`${TOOL_CONTRACT_OPEN}\n${contract}\n${TOOLS_CLOSE}`);
  return parts.join("\n\n");
}

/**
 * buildGeminiPrompt keeps only plain-text user/assistant/system turns, so a
 * tool round-trip (assistant tool_calls + role:"tool" results) would vanish and
 * the model would re-request the same tool. Rewrite those turns as text first:
 * tool calls as the `<tool>` envelope, tool results as a user-role line.
 */
export function flattenToolHistory(messages) {
  const names = new Map();
  for (const m of messages) for (const c of m.tool_calls || []) names.set(c.id, c.function?.name);
  return messages.map((m) => {
    if (m.role === "tool") {
      const name = names.get(m.tool_call_id) || m.name || "tool";
      return { role: "user", content: `Tool result (${name}): ${contentToText(m.content) || "(no output)"}` };
    }
    if (m.role === "assistant" && m.tool_calls?.length) {
      const calls = m.tool_calls.map((c) => {
        const args = typeof c.function?.arguments === "string" ? c.function.arguments : JSON.stringify(c.function?.arguments ?? {});
        return `<tool>{"name": ${JSON.stringify(c.function?.name)}, "arguments": ${args}}</tool>`;
      });
      return { role: "assistant", content: [m.content, ...calls].filter(Boolean).join("\n") };
    }
    return m;
  });
}

/**
 * Gemini Web answers tool-shaped questions with its OWN built-in widgets (live
 * weather, search, maps) instead of the client's tools — observed live: "what's
 * the weather in Tokyo" came back as a weather card with no tool call, while an
 * explicit "use the get_weather tool" produced a correct call. Append a
 * priority line to the shared contract so the client's tools win; the client's
 * data is authoritative and the built-in widget bypasses it entirely.
 */
function withClientToolPriority(prepared) {
  if (!prepared.hasTools) return prepared;
  const effectiveMessages = [...prepared.effectiveMessages];
  for (let i = effectiveMessages.length - 1; i >= 0; i--) {
    if (effectiveMessages[i]?.role !== "system") continue;
    effectiveMessages[i] = {
      ...effectiveMessages[i],
      content:
        `${effectiveMessages[i].content}\n` +
        "When a client tool above can answer the request, ALWAYS call it instead of using " +
        "your own built-in widgets (weather, search, maps, calculator). Do not answer with a " +
        "built-in widget result when a client tool covers the same data.",
    };
    break;
  }
  return { ...prepared, effectiveMessages };
}

const GEMINI_APP_ERROR_TEXT =
  /something went wrong|try again later|unusual traffic|verify you are human|encountering an error|try something else for you/i;
const GEMINI_QUOTA_TEXT =
  /used all of your requests|quota will reset|quota exceeded|reached your limit/i;

/**
 * Watch the app's batchexecute RPCs for a quota rejection.
 *
 * When an account is out of requests Gemini does not render the composer — it
 * replies inside a background XHR and bounces the page to the marketing root,
 * which is indistinguishable from a dead session by page content alone.
 *
 * @returns {() => string|null} read the captured quota message, if any
 */
function watchGeminiQuota(page) {
  let quota = null;
  const onResponse = (res) => {
    if (quota || !/\/BardChatUi\/data\/batchexecute/.test(res.url())) return;
    void res
      .text()
      .then((text) => {
        if (!GEMINI_QUOTA_TEXT.test(text)) return;
        quota = "Gemini says this account is out of quota: \"You've used all of your requests for this feature\" — wait for the reset, or add another account";
      })
      .catch(() => {});
  };
  page.on("response", onResponse);
  return () => quota;
}

/**
 * Detect a Gemini app page that loaded but cannot serve a conversation.
 *
 * gemini.google.com/app bounces back to the marketing root when it refuses the
 * session (expired Google cookie, Gemini Apps Activity off, flagged account),
 * and the "Chat with Gemini" button then surfaces a generic error card. Both
 * cases otherwise only show up as an opaque `waitForSelector` timeout, so name
 * the real cause instead.
 *
 * @returns {Promise<null | string>} null when the composer is usable, else a message
 */
async function geminiAppBlocker(page, readQuota = () => null) {
  const composer = await page.locator(".ql-editor, [contenteditable='true']").count();
  if (composer > 0) return null;
  const quota = readQuota();
  if (quota) return quota;
  const text = await page.evaluate(() => document.body?.innerText?.slice(0, 2000) ?? "").catch(() => "");
  if (isProxyBlockedPage(page.url(), text)) {
    return `Gemini refused the request ("Something went wrong")${blockingProxyHint()}`;
  }
  if (GEMINI_APP_ERROR_TEXT.test(text)) {
    return "Gemini refused the request (\"Something went wrong\") — the Google account cannot open Gemini. Sign in again, or enable Gemini Apps Activity for the account";
  }
  // Session refused: /app lands on the marketing splash (no route match, or a
  // visible "Chat with Gemini" CTA when the bounce kept the /app URL). The
  // quota RPC lands ~1s after the bounce, so give it a moment before blaming
  // the session — otherwise an out-of-quota account reads as "sign in again".
  const url = page.url();
  const marketing = /chat with gemini/i.test(text) || !/\/app(\/|$|\?)/.test(url);
  if (marketing) {
    for (let i = 0; i < 12; i++) {
      const late = readQuota();
      if (late) return late;
      await page.waitForTimeout(400);
    }
    return "Gemini did not open a chat session — open dashboard/providers/gemini-web, click Login via Browser and sign in to Google again (the account may also need Gemini Apps Activity enabled)";
  }
  return null;
}

/**
 * Open the Gemini app with the quota watcher already attached — the rejection
 * RPC fires during the initial load, so attaching after `goto` misses it.
 *
 * @returns {Promise<() => string|null>} quota reader for waitForGeminiComposer
 */
async function openGeminiApp(page) {
  const readQuota = watchGeminiQuota(page);
  await page.goto(GEMINI_URL, { waitUntil: "domcontentloaded", timeout: 20000 });
  return readQuota;
}

/**
 * Wait for the composer, polling so a refused session is reported by cause
 * instead of as a bare selector timeout.
 */
async function waitForGeminiComposer(page, readQuota = () => null, timeout = 10000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    const composer = await page.locator(".ql-editor, [contenteditable='true']").count();
    if (composer > 0) {
      return page.waitForSelector(".ql-editor, [contenteditable='true']", { timeout: 5000 });
    }
    const blocker = await geminiAppBlocker(page, readQuota);
    if (blocker) throw new Error(blocker);
    await page.waitForTimeout(400);
  }
  const quota = readQuota();
  if (quota) throw new Error(quota);
  const url = page.url();
  throw new Error(`Gemini composer did not appear within ${Math.round(timeout / 1000)}s (final URL: ${url})`);
}

/**
 * Parse cookie string, stripping attributes (Path, Domain, Expires, etc.)
 * Input: full browser cookie string or just "name=value; name2=value2"
 * Output: array of { name, value } pairs
 */
function parseCookies(raw) {
  return raw
    .split(";")
    .map((part) => part.trim())
    .filter(Boolean)
    .map((part) => {
      const eqIdx = part.indexOf("=");
      if (eqIdx === -1) return null;
      const name = part.substring(0, eqIdx).trim();
      const value = part.substring(eqIdx + 1).trim();
      // Skip cookie attributes that aren't name=value pairs
      if (!name || !value) return null;
      const lowerName = name.toLowerCase();
      if (
        ["path", "domain", "expires", "max-age", "secure", "httponly", "samesite"].includes(
          lowerName
        )
      ) {
        return null;
      }
      return { name, value };
    })
    .filter(Boolean);
}

function readCredentialString(value) {
  if (typeof value !== "string") return "";
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : "";
}

function readProviderSpecificString(providerSpecificData, keys) {
  if (
    !providerSpecificData ||
    typeof providerSpecificData !== "object" ||
    Array.isArray(providerSpecificData)
  ) {
    return "";
  }
  for (const key of keys) {
    const value = readCredentialString(providerSpecificData[key]);
    if (value) return value;
  }
  return "";
}

function resolveGeminiWebCookie(credentials) {
  const directCookie =
    readCredentialString(credentials?.apiKey) ||
    readCredentialString(credentials?.cookie);
  if (directCookie) return normalizeGeminiCookieInput(directCookie);

  const providerSpecificData = credentials?.providerSpecificData;
  const cookie = readProviderSpecificString(providerSpecificData, ["cookie"]);
  if (cookie) return normalizeGeminiCookieInput(cookie);

  const psid = readProviderSpecificString(providerSpecificData, ["__Secure-1PSID"]);
  const psidts = readProviderSpecificString(providerSpecificData, ["__Secure-1PSIDTS"]);
  return [
    psid ? normalizeGeminiCookieInput(psid, "__Secure-1PSID") : "",
    psidts ? normalizeGeminiCookieInput(psidts, "__Secure-1PSIDTS") : "",
  ]
    .filter(Boolean)
    .join("; ");
}

function errorResponse(status, error, extraHeaders = {}) {
  return new Response(JSON.stringify({ error }), {
    status,
    headers: { "Content-Type": "application/json", ...extraHeaders },
  });
}

// ─── Executor ───────────────────────────────────────────────────────────────

export class GeminiWebExecutor extends BaseExecutor {
  constructor() {
    super("gemini-web", { id: "gemini-web", baseUrl: GEMINI_URL });
  }

  /**
   * testConnection — validates the cookie format without making a network call
   * or launching Playwright. Returns true when the cookie is non-empty and
   * contains at least one name=value pair with a non-empty value.
   */
  async testConnection(credentials) {
    try {
      const cookie = resolveGeminiWebCookie(credentials);
      if (!cookie) return false;
      const pairs = parseCookies(cookie);
      return pairs.some((p) => p.value.length > 0);
    } catch {
      return false;
    }
  }

  async execute({ model, body, stream, credentials, signal, log, proxyOptions = null }) {
    const requestBody = body || {};

    // Gemini Web has no native function calling. Tools are emulated with the
    // shared `<tool>` prompt contract (translator/webTools.js) and parsed back
    // from the reply text, the same path ChatGPT Web uses.
    const requestedFunctions = requestBody.functions;
    if (requestedFunctions != null && (!Array.isArray(requestedFunctions) || requestedFunctions.length > 0)) {
      return {
        response: errorResponse(400, "Gemini Web does not support legacy function tools"),
        url: GEMINI_URL,
        headers: {},
        transformedBody: body,
        responseFormat: FORMATS.OPENAI,
      };
    }

    // `reasoning_effort` (Extended Thinking): eligible Gemini accounts DO
    // expose a real Extended Thinking toggle in the UI, so it is attempted,
    // verified via read-back, and only THEN rejected if it cannot be confirmed.
    const wantsExtendedThinking = requestsThinkingBudget(requestBody.reasoning_effort);

    const cookie = resolveGeminiWebCookie(credentials);
    if (!cookie) {
      return {
        response: errorResponse(401, "Missing Gemini cookies"),
        url: GEMINI_URL,
        headers: {},
        transformedBody: body,
        responseFormat: FORMATS.OPENAI,
      };
    }

    const messages = requestBody.messages || [];

    // gemini-web is stateless (a fresh /app page per request), so the full
    // multi-turn history is flattened into the single prompt to preserve prior
    // context across turns.
    const { hasTools, requestedTools: toolDefs, toolContract, answerMarker, effectiveMessages } = withClientToolPriority(
      prepareToolMessages(requestBody, flattenToolHistory(messages), {
        dialect: "raw",
        contract: "separate",
        maxChars: GEMINI_TOOL_CONTRACT_BUDGET,
      })
    );
    const builtPrompt = buildGeminiPrompt(effectiveMessages, { toolContract });
    // Gemini's UI accepts any amount of text but silently delivers only the first ~24k
    // chars to the model (measured, see GEMINI_PROMPT_CHAR_LIMIT). Past that it answers
    // from a fragment, so a long harness prompt arrives as "pasted material with no task".
    // Clamp here — the request and its framing survive, the over-limit middle does not.
    const { prompt, truncated: promptTruncated, droppedChars } = clampGeminiPrompt(builtPrompt);
    if (promptTruncated) {
      log?.warn?.(
        "GEMINI-WEB",
        `prompt ${builtPrompt.length} chars exceeds ${GEMINI_PROMPT_CHAR_LIMIT} — dropped ${droppedChars} chars of instructions before sending`
      );
      // Losing most of the prompt is not a trim, it is a different request. Answering from
      // the remnant guarantees the boilerplate reply the detectors then have to catch.
      if (droppedChars > Math.max(TRUNCATION_REFUSAL_MIN_CHARS, builtPrompt.length * TRUNCATION_REFUSAL_RATIO)) {
        log?.warn?.(
          "GEMINI-WEB",
          `refusing ${builtPrompt.length}-char prompt: ${droppedChars} chars (${Math.round((droppedChars / builtPrompt.length) * 100)}%) cannot fit in ${GEMINI_PROMPT_CHAR_LIMIT}`
        );
        return {
          response: errorResponse(413, {
            message:
              `gemini-web is a browser mirror capped at ${GEMINI_PROMPT_CHAR_LIMIT} characters: ` +
              `this prompt is ${builtPrompt.length} and ${droppedChars} of it would be dropped, ` +
              `so the model would answer from a fragment. Route this prompt to an API model.`,
            type: "invalid_request_error",
            code: GEMINI_WEB_PROMPT_TOO_LONG_CODE,
          }),
          url: GEMINI_URL,
          headers: {},
          transformedBody: body,
          responseFormat: FORMATS.OPENAI,
        };
      }
    }

    // A system-only request (no user message at all) must still 400 — since
    // the system text is prepended, `prompt` alone is no longer a reliable
    // "no user message" signal.
    const hasUserMessage = messages.some(
      (m) => m.role === "user" && typeof m.content === "string" && m.content.trim().length > 0
    );

    if (!prompt || !hasUserMessage) {
      return {
        response: errorResponse(400, "No user message found"),
        url: GEMINI_URL,
        headers: {},
        transformedBody: body,
        responseFormat: FORMATS.OPENAI,
      };
    }

    // Resolved up front — also drives the in-browser mode-selection step
    // below, before anything is typed.
    const modelId = model || DEFAULT_MODEL_ID;

    let browser = null;
    let context = null;
    let abortBrowser = null;
    let playwrightProxy = null;
    try {
      if (signal?.aborted) {
        throw signal.reason instanceof Error ? signal.reason : new Error("Request aborted");
      }
      playwrightProxy = resolvePlaywrightProxy(proxyOptionsFromCredentials(credentials, proxyOptions));
      const { acquireGeminiBrowser } = await import("./gemini-web/browserLease.js");
      browser = await acquireGeminiBrowser(launchGeminiChromium);
      // Holder so the abort listener keeps working after the streaming path
      // moves context ownership into the ReadableStream.
      const session = { context: null };
      abortBrowser = () => {
        void session.context?.close().catch(() => {});
      };
      signal?.addEventListener("abort", abortBrowser, { once: true });

      context = await browser.newContext({
        userAgent: GEMINI_USER_AGENT,
        ...(playwrightProxy ? { proxy: playwrightProxy } : {}),
      });
      session.context = context;

      await context.addCookies(toPlaywrightCookies(cookie, ".google.com"));

      const page = await context.newPage();

      const readQuota = await openGeminiApp(page);
      if (signal?.aborted) {
        throw signal.reason instanceof Error ? signal.reason : new Error("Request aborted");
      }
      // The composer selector is the readiness check. A fixed sleep ran even
      // when the editor was already there, and still raced a slow load.
      await waitForGeminiComposer(page, readQuota);

      // Verify the requested Gemini UI mode is actually active BEFORE anything
      // is typed. Selection is resolved from the live picker rows each time (no
      // fixed selector to go stale after a Google release) and the mode the page
      // already opens on is confirmed without a click; a confirmed read-back is
      // still required, or the request is rejected instead of silently running
      // the account default under the requested model's label.
      if (model) {
        const modelSelection = await selectGeminiModel(page, modelId);
        if (!modelSelection.confirmed) {
          log?.warn?.(
            "GEMINI-WEB",
            `Rejected request: could not confirm Gemini UI mode for "${modelId}" (${modelSelection.reason})`
          );
          return {
            response: errorResponse(
              400,
              {
                message: describeModeSelectionFailure(modelId, modelSelection.reason),
                type: "invalid_request_error",
                code: GEMINI_WEB_UNSUPPORTED_CONTROL_CODE,
              }
            ),
            url: GEMINI_URL,
            headers: {},
            transformedBody: body,
            responseFormat: FORMATS.OPENAI,
          };
        }
      }

      // Extended Thinking: same detect-and-verify, fail-closed pattern as
      // model selection above — attempted only when requested, never assumed
      // available.
      if (wantsExtendedThinking) {
        const thinkingSelection = await selectGeminiExtendedThinking(page);
        if (!thinkingSelection.confirmed) {
          log?.warn?.(
            "GEMINI-WEB",
            `Rejected request: could not confirm Extended Thinking is available (${thinkingSelection.reason})`
          );
          return {
            response: errorResponse(
              400,
              {
                message: describeModeSelectionFailure("Extended Thinking", thinkingSelection.reason),
                type: "invalid_request_error",
                code: GEMINI_WEB_UNSUPPORTED_CONTROL_CODE,
              }
            ),
            url: GEMINI_URL,
            headers: {},
            transformedBody: body,
            responseFormat: FORMATS.OPENAI,
          };
        }
      }

      // Type and send message. sendGeminiPrompt confirms a user bubble landed
      // before we start waiting: the composer silently drops a send when it
      // re-renders mid-submit, which used to surface as a 30s "no first token".
      await waitForGeminiComposer(page, readQuota);
      const sentPrompt = await sendGeminiPrompt({ page, prompt });
      if (!sentPrompt.sent) throw new Error("Gemini composer did not accept the message (the send was swallowed)");

      // Reply capture is DOM-based (see ./gemini-web/domCapture.js): the
      // current client streams over batchexecute rpcids that Google rotates,
      // and those bodies can't be re-read via CDP once the stream completes.
      const baseReply = await readReplyState(page);

      if (stream && hasTools) {
        // Tool mode buffers the whole reply: the <tool> block can only be parsed once complete.
        // The shared tool-mode builder consumes an OpenAI completion, so this branch keeps the
        // OpenAI shape and declares it explicitly (see the execute() contract note).
        let responseText = await waitForGeminiReply({ page, baseCount: baseReply.count, baseText: baseReply.lastText, signal });
        responseText = await settleGeminiReply(page, prompt, responseText, toolDefs, signal, answerMarker);
        responseText = stripAnswerMarker(responseText, answerMarker);
        return {
          response: await buildToolModeResponse(
            new Response(JSON.stringify(buildOpenAIChatCompletion(responseText, modelId)), { status: 200, headers: { "Content-Type": "application/json" } }),
            toolDefs,
            true,
            { idSeed: "gweb", cid: `chatcmpl-${Date.now()}`, created: Math.floor(Date.now() / 1000), model: modelId }
          ),
          url: GEMINI_URL,
          headers: {},
          transformedBody: body,
          responseFormat: FORMATS.OPENAI,
        };
      }
      if (stream) {
        const encoder = new TextEncoder();
        const streamPage = page;
        const streamContext = context;
        const streamBrowser = browser;
        context = null; // ownership moves into the stream
        browser = null;
        const readable = new ReadableStream(
          {
            async start(controller) {
              const push = (text) =>
                controller.enqueue(
                  encoder.encode(`data: ${JSON.stringify(buildGeminiStreamChunk(text, modelId))}\n\n`)
                );
              // Hold the head of the reply until it is long enough to judge: the boilerplate
              // families are short, and a delta already sent cannot be taken back.
              let held = "";
              let released = false;
              try {
                let responseText = await waitForGeminiReply({
                  page: streamPage,
                  baseCount: baseReply.count,
                  baseText: baseReply.lastText,
                  signal,
                  onDelta: (delta, full) => {
                    if (released) {
                      push(delta);
                      return;
                    }
                    held = full || held + delta;
                    // The contract asks for a marker as the first line; until it arrives the
                    // head is not judgeable and the reply may still be a denial, so keep
                    // holding. Once the marker lands, the rest is a real answer.
                    const markerPending = Boolean(answerMarker) && !hasAnswerMarker(held, answerMarker);
                    if (held.length < STREAM_SNIFF_CHARS || markerPending) return;
                    if (isWebBoilerplateReply(held, { hasTools: Boolean(toolDefs?.length), answerMarker })) return;
                    released = true;
                    push(held);
                  },
                });
                if (!released) {
                  // Still held: either a short answer or boilerplate. Settle decides, and the
                  // client gets exactly one reply instead of an unanswerable fragment.
                  responseText = await settleGeminiReply(streamPage, prompt, responseText, toolDefs, signal, answerMarker);
                  push(stripAnswerMarker(responseText, answerMarker));
                }
                push(""); // finishReason STOP
                controller.enqueue(encoder.encode(SSE_DONE));
                controller.close();
              } catch (error) {
                // HTTP 200 is already sent, so this is the only honest way to say "no answer":
                // the pipeline turns an aborted stream into an error the client can act on.
                controller.error(
                  error instanceof Error ? error : new Error(error?.message || "gemini-web stream failed")
                );
              } finally {
                await streamPage.close().catch(() => {});
                await streamContext.close().catch(() => {});
                const { releaseGeminiBrowser } = await import("./gemini-web/browserLease.js");
                await releaseGeminiBrowser(streamBrowser);
              }
            },
          },
          { highWaterMark: 16384 }
        );
        return {
          response: new Response(readable, {
            status: 200,
            headers: { ...SSE_HEADERS_NO_BUFFER },
          }),
          url: GEMINI_URL,
          headers: {},
          transformedBody: body,
          responseFormat: FORMATS.GEMINI,
        };
      }

      let responseText = await waitForGeminiReply({
        page,
        baseCount: baseReply.count,
        baseText: baseReply.lastText,
        signal,
      });
      responseText = await settleGeminiReply(page, prompt, responseText, toolDefs, signal, answerMarker);
      responseText = stripAnswerMarker(responseText, answerMarker);

      if (hasTools) {
        const toolResponse = await buildToolModeResponse(
          new Response(JSON.stringify(buildOpenAIChatCompletion(responseText, modelId)), {
            status: 200,
            headers: { "Content-Type": "application/json" },
          }),
          toolDefs,
          false,
          { idSeed: "gweb" }
        );
        return {
          response: toolResponse,
          url: GEMINI_URL,
          headers: {},
          transformedBody: body,
          responseFormat: FORMATS.OPENAI,
        };
      }

      return {
        response: new Response(JSON.stringify(buildGeminiCompletion(responseText, modelId, "STOP")), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }),
        url: GEMINI_URL,
        headers: {},
        transformedBody: body,
        responseFormat: FORMATS.GEMINI,
      };
    } catch (error) {
      const rawMessage = error instanceof Error ? error.message : "Unknown error";
      // Proxy misconfiguration is a bad request: retrying or falling back to
      // another account cannot fix it, and it must not trip the circuit breaker.
      if (error instanceof GeminiProxyConfigError) {
        return {
          response: errorResponse(400, rawMessage),
          url: GEMINI_URL,
          headers: {},
          transformedBody: body,
          responseFormat: FORMATS.OPENAI,
        };
      }
      // A missing Playwright browser is a host/config problem, not a transient
      // upstream fault. Surface an actionable error and tag it with the
      // connection-cooldown hint so accountFallback skips the provider circuit
      // breaker and applies a short, non-exponential cooldown instead of
      // looping on a retryable 500.
      if (isMissingBrowserExecutable(rawMessage)) {
        return {
          response: errorResponse(
            503,
            "Gemini Web needs a Chrome/Chromium binary. Install Google Chrome, set NINEROUTER_BROWSER_BIN " +
              "or CHROME_PATH to an existing Chrome, or run `npx playwright-core install chromium`."
          ),
          url: GEMINI_URL,
          headers: {},
          transformedBody: body,
          responseFormat: FORMATS.OPENAI,
        };
      }
      // Gemini's app rendered an inline error card instead of an answer (and a
      // same-page resend did not clear it). That is an upstream fault on this
      // account, not a bad request: map to 502 so account fallback retries the
      // next account instead of failing the request or locking the model.
      if (error instanceof GeminiAppError || isGeminiAppError(rawMessage)) {
        return {
          response: errorResponse(502, rawMessage),
          url: GEMINI_URL,
          headers: {},
          transformedBody: body,
          responseFormat: FORMATS.OPENAI,
        };
      }
      // Playwright selector/click timeout errors are terminal — they indicate
      // the page DOM does not match expectations (e.g. Gemini changed their UI
      // or the session is so expired it lands on a different page). Return 400
      // so the account-fallback system does NOT retry this request as a
      // transient 5xx.
      if (
        error instanceof Error &&
        (error.name === "TimeoutError" ||
          rawMessage.includes("waitForSelector") ||
          rawMessage.includes("Timeout") ||
          rawMessage.includes("actionability") ||
          rawMessage.includes("interception"))
      ) {
        return {
          response: errorResponse(400, rawMessage),
          url: GEMINI_URL,
          headers: {},
          transformedBody: body,
          responseFormat: FORMATS.OPENAI,
        };
      }
      if (error?.name === "AbortError" || /aborted/i.test(rawMessage)) {
        return {
          response: errorResponse(499, rawMessage),
          url: GEMINI_URL,
          headers: {},
          transformedBody: body,
          responseFormat: FORMATS.OPENAI,
        };
      }
      return {
        response: errorResponse(500, rawMessage),
        url: GEMINI_URL,
        headers: {},
        transformedBody: body,
        responseFormat: FORMATS.OPENAI,
      };
    } finally {
      if (abortBrowser) signal?.removeEventListener("abort", abortBrowser);
      // Close this request's context. The Chromium process stays warm until it
      // has been idle.
      try {
        await context?.close();
      } catch {
        /* ignore close errors */
      }
      if (browser) {
        const { releaseGeminiBrowser } = await import("./gemini-web/browserLease.js");
        await releaseGeminiBrowser(browser);
      }
    }
  }

  /**
   * Generate image(s) through the Gemini web UI's built-in image generation,
   * then download the rendered image in-page as base64.
   * Used by the /v1/images/generations adapter.
   *
   * @returns {Promise<Array<{ b64: string, mime: string, width?: number, height?: number }>>}
   */
  async generateMedia({ prompt, n = 1, size, credentials, signal, log, proxyOptions = null }) {
    if (!prompt) throw new Error("prompt is required for image generation");
    const cookie = resolveGeminiWebCookie(credentials);
    if (!cookie) throw new Error("Missing Gemini cookies");

    const results = [];
    for (let i = 0; i < Math.max(1, n); i++) {
      log?.info?.("GEMINI-WEB", `generateMedia attempt ${i + 1}/${n}`);
      let browser = null;
      let context = null;
      try {
        const { acquireGeminiBrowser } = await import("./gemini-web/browserLease.js");
        const playwrightProxy = resolvePlaywrightProxy(proxyOptionsFromCredentials(credentials, proxyOptions));
        browser = await acquireGeminiBrowser(launchGeminiChromium);
        context = await browser.newContext({
          userAgent: GEMINI_USER_AGENT,
          ...(playwrightProxy ? { proxy: playwrightProxy } : {}),
        });
        await context.addCookies(toPlaywrightCookies(cookie, ".google.com"));
        const page = await context.newPage();
        const readQuota = await openGeminiApp(page);
        const inputEl = await waitForGeminiComposer(page, readQuota);
        await inputEl.click();
        await page.keyboard.insertText(buildImagePrompt(prompt, size));
        await page.waitForTimeout(300);
        await page.keyboard.press("Enter");
        const media = await waitForGeminiImage(page, { signal });
        results.push(media);
      } finally {
        try {
          await context?.close();
        } catch {
          /* ignore close errors */
        }
        if (browser) {
          const { releaseGeminiBrowser } = await import("./gemini-web/browserLease.js");
          await releaseGeminiBrowser(browser);
        }
      }
    }
    return results;
  }
}

export default GeminiWebExecutor;
