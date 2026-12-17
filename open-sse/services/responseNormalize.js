/**
 * Provider response normalization.
 *
 * Two jobs:
 *  1. Detect "wall" responses — 2xx bodies that are NOT model output but a quota /
 *     allowance / entitlement notice (e.g. the Synap402 block). Those must trigger
 *     combo fallback instead of being delivered as an answer.
 *  2. Strip `<final_answer>…</final_answer>` envelopes so clients never see raw XML,
 *     streaming (tags split across chunks) and non-streaming alike.
 */

const OPEN_TAG = "<final_answer>";
const CLOSE_TAG = "</final_answer>";

// Wall framing that never appears in genuine model output.
const NOTICE_PATTERNS = [
  /notice\s*[—–-]\s*not\s+model\s+output/i,
  /free\s+allowance[\s\S]{0,80}(used\s+up|exhausted|expired)/i,
  /allowance\s+resets\s+at[\s\S]{0,200}(not\s+sent|nothing\s+was\s+charged|upgrade|plan)/i,
  /request\s+was\s+not\s+sent[\s\S]{0,200}(nothing\s+was\s+charged|allowance|quota|limit)/i,
];

// Wall phrasing shared by many providers.
const QUOTA_WALL_PATTERNS = [
  /quota\s+(exceeded|exhausted|limit\s+(hit|reached))/i,
  /rate\s+limit\s+(exceeded|hit|reached)/i,
  /too\s+many\s+requests/i,
  /insufficient\s+(credits?|quota|balance)/i,
  /\b(limit|allowance)\s+(hit|reached|exhausted)\b/i,
];

/**
 * Detect a quota / allowance / entitlement notice (a wall), not model output.
 * Deliberately strict: generic words like "limit" alone are not enough, otherwise
 * an ordinary answer about rate limits would be mistaken for a wall.
 */
export function isNoticeOrQuotaResponse(text) {
  if (typeof text !== "string") return false;
  const trimmed = text.trim();
  if (!trimmed) return false;

  if (trimmed.toLowerCase().includes("synap402")) return true;
  if (NOTICE_PATTERNS.some((re) => re.test(trimmed))) return true;

  // Generic quota walls: only when short (a notice, not an essay about limits).
  return trimmed.length <= 1200 && QUOTA_WALL_PATTERNS.some((re) => re.test(trimmed));
}

/** True when the text is exactly one `<final_answer>…</final_answer>` envelope. */
export function isFinalAnswerEnvelope(text) {
  if (typeof text !== "string") return false;
  return /^\s*<final_answer>[\s\S]*<\/final_answer>\s*$/i.test(text);
}

function tailHeldForTag(lower, tag) {
  const max = Math.min(tag.length - 1, lower.length);
  for (let n = max; n > 0; n--) {
    if (lower.slice(-n) === tag.slice(0, n)) return n;
  }
  return 0;
}

/**
 * Streaming-safe `<final_answer>` tag stripper. Inner content is emitted immediately
 * (no dead air); only a trailing fragment that could be the start of a tag is held
 * back until the next chunk resolves it.
 *
 * @returns {{push(chunk: string): string, flush(): string, sawEnvelope(): boolean}}
 */
export function createFinalAnswerStripper() {
  let carry = "";
  let sawEnvelope = false;

  return {
    push(chunk) {
      if (typeof chunk !== "string" || !chunk) return "";
      const text = carry + chunk;
      carry = "";
      const lower = text.toLowerCase();
      let out = "";
      let i = 0;
      while (i < text.length) {
        const open = lower.indexOf(OPEN_TAG, i);
        const close = lower.indexOf(CLOSE_TAG, i);
        let next = Math.min(open === -1 ? Infinity : open, close === -1 ? Infinity : close);
        if (next === Infinity) next = -1;
        if (next === -1) {
          out += text.slice(i);
          break;
        }
        sawEnvelope = true;
        out += text.slice(i, next);
        i = next + (next === open ? OPEN_TAG.length : CLOSE_TAG.length);
      }
      // Hold back a trailing fragment that may be the beginning of a tag.
      const hold = Math.max(tailHeldForTag(lower, OPEN_TAG), tailHeldForTag(lower, CLOSE_TAG));
      if (hold > 0 && out.length >= hold) {
        carry = out.slice(out.length - hold);
        out = out.slice(0, out.length - hold);
      } else if (hold > 0) {
        carry = out;
        out = "";
      }
      return out;
    },
    flush() {
      const rest = carry;
      carry = "";
      return rest;
    },
    sawEnvelope() {
      return sawEnvelope;
    },
  };
}

/**
 * Non-streaming normalization: strip envelope tags; when the envelope carried only
 * workspace/range metadata, render it as one readable line instead of raw XML.
 */
export function normalizeFinalAnswer(text) {
  if (typeof text !== "string" || !text) return text;
  const stripper = createFinalAnswerStripper();
  const inner = (stripper.push(text) + stripper.flush()).trim();
  if (!stripper.sawEnvelope()) return text;

  const workspace = inner.match(/\/?\s*workspace:\s*(.+)/i);
  const range = inner.match(/\/?\s*range:\s*(.+)/i);
  if (workspace && range) {
    return `workspace: ${workspace[1].trim()} · range: ${range[1].trim()}`;
  }
  return inner;
}

/** Extract the assistant text from a response body in any supported client format. */
export function extractAssistantText(body) {
  if (!body || typeof body !== "object") return "";

  const joinParts = (content) => {
    if (typeof content === "string") return content;
    if (Array.isArray(content)) {
      return content.map((p) => (typeof p === "string" ? p : p?.text || "")).join("");
    }
    return "";
  };

  if (Array.isArray(body.choices)) {
    const msg = body.choices[0]?.message || body.choices[0]?.delta || {};
    const text = joinParts(msg.content);
    if (text) return text;
  }
  if (Array.isArray(body.content)) {
    const text = body.content.filter((c) => c?.type === "text").map((c) => c.text || "").join("\n");
    if (text) return text;
  }
  const candidateParts = body.candidates?.[0]?.content?.parts;
  if (Array.isArray(candidateParts)) {
    const text = candidateParts.filter((p) => p?.text && p.thought !== true).map((p) => p.text).join("");
    if (text) return text;
  }
  if (typeof body.content === "string") return body.content;
  if (typeof body.text === "string") return body.text;
  if (typeof body.output_text === "string") return body.output_text;
  return "";
}

/**
 * Wall text when a 2xx body is a quota/allowance notice instead of model output,
 * otherwise "". Used by combos to fail over instead of delivering the wall.
 */
export function noticeTextFromBody(body) {
  const text = extractAssistantText(body);
  return isNoticeOrQuotaResponse(text) ? text : "";
}

/** Collapse a wall/notice text into one readable line for logs and error messages. */
export function summarizeNotice(text, max = 400) {
  const flat = String(text || "").replace(/\s+/g, " ").trim();
  if (!flat) return "provider returned a quota notice instead of an answer";
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
}

/**
 * Reset time named by a wall notice, in epoch ms, or null when the text carries none.
 * A wall says when the allowance comes back ("resets at 00:00 UTC (2026-12-03T00:00:00.000Z)"),
 * and honouring it means the account is skipped until then instead of being retried after the
 * generic 2s quota backoff and hitting the same wall again.
 */
export function noticeResetMs(text, now = Date.now()) {
  const flat = String(text || "");
  if (!flat) return null;

  // Absolute ISO timestamp anywhere in the notice.
  const iso = flat.match(/\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z?/);
  if (iso) {
    const ts = Date.parse(iso[0].endsWith("Z") ? iso[0] : `${iso[0]}Z`);
    if (Number.isFinite(ts) && ts > now) return ts;
  }

  // "resets at HH:MM UTC" with no date: the next occurrence of that wall-clock time.
  const hhmm = flat.match(/(?:resets?|reset|renews?|available)\s+(?:at|on)?\s*(\d{1,2}):(\d{2})\s*UTC/i);
  if (hhmm) {
    const hours = Number(hhmm[1]);
    const minutes = Number(hhmm[2]);
    if (hours < 24 && minutes < 60) {
      const d = new Date(now);
      d.setUTCHours(hours, minutes, 0, 0);
      let ts = d.getTime();
      if (ts <= now) ts += 24 * 60 * 60 * 1000;
      return ts;
    }
  }
  return null;
}

const REMINDER_OPEN_RE = /<system-reminder\b[^>]*>/i;
const REMINDER_CLOSE_RE = /<\/system-reminder>/i;

function tailPrefixLen(lower, token) {
  const max = Math.min(token.length - 1, lower.length);
  for (let n = max; n > 0; n--) {
    if (lower.slice(-n) === token.slice(0, n)) return n;
  }
  return 0;
}

/**
 * Streaming-safe `<system-reminder ...>...</system-reminder>` stripper.
 * Preserves tags inside triple-backtick code fences or immediately preceded by an inline backtick.
 * Unclosed trailing `<system-reminder>` blocks are discarded on flush().
 *
 * @returns {{push(chunk: string): string, flush(): string, sawReminder(): boolean}}
 */
export function createSystemReminderStripper() {
  let carry = "";
  let inFence = false;
  let inOpenTag = false;
  let inReminder = false;
  let saw = false;

  const findNextOutsideBacktick = (str, lower, fromIndex) => {
    let idx = fromIndex;
    while (idx < str.length) {
      const pos = lower.indexOf("<system-reminder", idx);
      if (pos === -1) return -1;
      const prevChar = pos > 0 ? str[pos - 1] : "";
      const nextChar = str[pos + 16] || "";
      const isTagBoundary = !nextChar || /[\s>/]/.test(nextChar);
      if (prevChar !== "`" && isTagBoundary) return pos;
      idx = pos + 16;
    }
    return -1;
  };

  const holdTail = (str) => {
    const lower = str.toLowerCase();
    const openHold = tailPrefixLen(lower, "<system-reminder");
    const fenceHold = tailPrefixLen(lower, "```");
    const hold = Math.max(openHold, fenceHold);
    if (hold > 0) {
      carry = str.slice(str.length - hold);
      return str.slice(0, str.length - hold);
    }
    return str;
  };

  return {
    push(chunk) {
      if (typeof chunk !== "string" || !chunk) return "";
      const text = carry + chunk;
      carry = "";
      let out = "";
      let i = 0;

      while (i < text.length) {
        if (inOpenTag) {
          const gt = text.indexOf(">", i);
          if (gt === -1) {
            carry = text.slice(i);
            return out;
          }
          inOpenTag = false;
          inReminder = true;
          i = gt + 1;
          continue;
        }

        if (inReminder) {
          const lower = text.toLowerCase();
          const closeIdx = lower.indexOf("</system-reminder>", i);
          if (closeIdx === -1) {
            const hold = tailPrefixLen(lower.slice(i), "</system-reminder>");
            carry = hold > 0 ? text.slice(text.length - hold) : "";
            return out;
          }
          inReminder = false;
          i = closeIdx + "</system-reminder>".length;
          continue;
        }

        if (inFence) {
          const closeFence = text.indexOf("```", i);
          if (closeFence === -1) {
            const hold = tailPrefixLen(text.slice(i), "```");
            if (hold > 0) {
              out += text.slice(i, text.length - hold);
              carry = text.slice(text.length - hold);
            } else {
              out += text.slice(i);
            }
            return out;
          }
          out += text.slice(i, closeFence + 3);
          inFence = false;
          i = closeFence + 3;
          continue;
        }

        // Outside fence & outside reminder: scan for earliest ``` or <system-reminder
        const fencePos = text.indexOf("```", i);
        const remPos = findNextOutsideBacktick(text, text.toLowerCase(), i);

        if (fencePos !== -1 && (remPos === -1 || fencePos < remPos)) {
          out += text.slice(i, fencePos + 3);
          inFence = true;
          i = fencePos + 3;
          continue;
        }

        if (remPos !== -1) {
          out += text.slice(i, remPos);
          // Check if `<system-reminder` might be incomplete at the very end (e.g. `<system-reminder` with no `>` yet)
          const after = text.slice(remPos + 16);
          if (!after) {
            // Could be followed by a non-tag char or attributes; wait for more chars
            carry = text.slice(remPos);
            return out;
          }
          saw = true;
          inOpenTag = true;
          i = remPos + 16;
          continue;
        }

        // Neither found: hold back any trailing partial prefix of ``` or <system-reminder
        out += holdTail(text.slice(i));
        break;
      }

      return out;
    },
    flush() {
      const rest = carry;
      carry = "";
      if (inOpenTag || inReminder) return "";
      return rest;
    },
    sawReminder() {
      return saw;
    },
  };
}

/**
 * Strip `<system-reminder ...>...</system-reminder>` blocks (and unclosed trailing
 * `<system-reminder ...>` leaks) outside markdown code fences / inline backticks.
 * Leaves text untouched if no `<system-reminder>` block was removed.
 */
export function stripSystemReminders(text) {
  if (typeof text !== "string" || !text) return text;
  if (!/<system-reminder\b/i.test(text)) return text;
  const stripper = createSystemReminderStripper();
  const cleaned = stripper.push(text) + stripper.flush();
  if (!stripper.sawReminder()) return text;
  return cleaned.replace(/\n{3,}/g, "\n\n").trim();
}

/**
 * Compose `<final_answer>` stripping and `<system-reminder>` stripping for streaming paths.
 *
 * @returns {{push(chunk: string): string, flush(): string, sawEnvelope(): boolean, sawReminder(): boolean}}
 */
export function createResponseTextStripper() {
  const fa = createFinalAnswerStripper();
  const sr = createSystemReminderStripper();
  return {
    push(chunk) {
      const step1 = fa.push(chunk);
      return step1 ? sr.push(step1) : "";
    },
    flush() {
      const faTail = fa.flush();
      const step2 = faTail ? sr.push(faTail) : "";
      return step2 + sr.flush();
    },
    sawEnvelope() {
      return fa.sawEnvelope();
    },
    sawReminder() {
      return sr.sawReminder();
    },
  };
}

/**
 * Non-streaming normalization: normalize `<final_answer>` envelopes and strip leaked
 * `<system-reminder>` blocks.
 */
export function normalizeResponseText(text) {
  if (typeof text !== "string" || !text) return text;
  return stripSystemReminders(normalizeFinalAnswer(text));
}

const WORKSPACE_RANGE_MULTILINE_RE =
  /^\s*\/?\s*workspace\s*:\s*[^\n]+\r?\n\s*\/?\s*range\s*:\s*m\d+\s*[–—-]\s*m?\d+\b/i;
const WORKSPACE_RANGE_ONELINE_RE =
  /^\s*\/?\s*workspace\s*:\s*[^\n·]+·\s*range\s*:\s*m\d+\s*[–—-]\s*m?\d+\b/i;
const RANGE_SUMMARY_RE =
  /^\s*\/?\s*range\s*:\s*m\d+\s*[–—-]\s*m?\d+\b[\s\S]{0,120}\bsummary\s*:/i;

// Spec 035 FR-007: internal orchestration markers. A 2xx body containing these is an
// upstream echo of our planner/routing prompt, not an answer. Strong markers never appear
// in genuine user-facing prose; weak fragments only count alongside plan/brain vocabulary
// so an ordinary answer that quotes "skipped: none" is not blocked.
const INTERNAL_ECHO_STRONG = [
  { class: "execution_plan_wrapper", re: /\[\s*EXECUTION PLAN FROM BRAIN\s*\]/i },
  { class: "brain_system_prompt", re: /You are the BRAIN\b/i },
  { class: "planner_system_prompt", re: /You are the PLANNER of a multi-agent team/i },
  // Plain-text tool/plan wrapper emitted by models (observed live 2026-12-17: a
  // worker answered with an "[explore tool call]" block instead of an answer).
  { class: "explore_tool_call", re: /\[\s*explore tool call\s*\]/i },
];
const INTERNAL_ECHO_WEAK = [
  { class: "selection_fragment", re: /\bskipped\s*:\s*none\b/i },
  { class: "routing_fragment", re: /\badd when\s*:/i },
];

/**
 * Marker class when `text` echoes internal planner/routing instructions, otherwise "".
 * Returns the class name only (never the matched prompt) so traces stay safe.
 */
export function detectInternalEchoMarker(text) {
  if (typeof text !== "string") return "";
  const trimmed = text.trim();
  if (!trimmed || trimmed.length > 20000) return "";
  for (const marker of INTERNAL_ECHO_STRONG) if (marker.re.test(trimmed)) return marker.class;
  const planContext = /you are the brain|you are the planner|execution plan from brain/i.test(trimmed);
  if (planContext) for (const marker of INTERNAL_ECHO_WEAK) if (marker.re.test(trimmed)) return marker.class;
  return "";
}

/**
 * True when a 2xx reply is echoed harness compaction metadata (`/workspace: ... range: m...`)
 * and/or only `<system-reminder>` blocks rather than an actual answer.
 */
export function isEchoedContextResponse(text) {
  if (typeof text !== "string") return false;
  const trimmed = text.trim();
  if (!trimmed || trimmed.length > 6000) return false;
  // Internal planner/routing echo (spec 035): never deliver it as an answer.
  if (detectInternalEchoMarker(trimmed)) return true;
  const hadReminder = REMINDER_OPEN_RE.test(trimmed) || REMINDER_CLOSE_RE.test(trimmed);
  const withoutTags = stripSystemReminders(trimmed.replace(/<\/?final_answer>/gi, "")).trim();
  if (!withoutTags && hadReminder) return true;
  if (!withoutTags) return false;
  return (
    WORKSPACE_RANGE_MULTILINE_RE.test(withoutTags) ||
    WORKSPACE_RANGE_ONELINE_RE.test(withoutTags) ||
    RANGE_SUMMARY_RE.test(withoutTags)
  );
}

/**
 * Echoed context text when a 2xx body is echoed harness context instead of model output,
 * otherwise "". Used by chat.js and combos to fail over instead of delivering garbage.
 */
export function echoedContextFromBody(body) {
  const text = extractAssistantText(body);
  return isEchoedContextResponse(text) ? text : "";
}
