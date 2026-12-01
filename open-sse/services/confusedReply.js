// Web-mirror providers (gemini-web, chatgpt-web, …) drive a real chat UI, so a big
// system prompt + flattened history can be read as PASTED MATERIAL: the model replies
// "It looks like you pasted a system prompt for a coding assistant harness… What would
// you like help with today?" instead of doing the work. The content was all present —
// the framing was misread — so the reply is a transient upstream fault, not an answer.
//
// Detection is deliberately narrow: the reply must SAY it was given pasted material AND
// offer to wait for a task (or say the task was missing). A short answer, or one that
// explains "you pasted X, here is what it means", never matches.
const PASTED_LOOKS_LIKE =
  /\b(?:looks like|seems like|appears? (?:that )?(?:you'?ve|you have))\b[^.\n]{0,100}\b(?:pasted|pasting|pasted-in|pasted a|pasted an)\b/i;
const PASTED_NOUN =
  /\b(?:you'?ve|you have|you)\s+(?:just\s+|only\s+)?pasted\b[^.\n]{0,80}\b(?:system prompt|instructions|prompt|code|text|block|document|transcript|conversation)\b/i;
const PASTED_NO_TASK =
  /\bpasted\b[^.\n]{0,80}\b(?:without|no)\b[^.\n]{0,40}\b(?:question|request|task|instruction|prompt to answer)\b/i;
// "Your message again contains a pasted block of coding-agent instructions"
const PASTED_CONTAINS =
  /\b(?:message|prompt|input|request|text|turn)\b[^.\n]{0,40}\b(?:again )?(?:contains?|includes?|has)\b[^.\n]{0,20}\bpasted\b/i;
// Same claim without the word "pasted": the model says the turn carried no task.
// Live 2026-12-01: "It looks like your message only includes placeholder rules and no
// specific task or question. What would you like to work on?"
const MISSING_TASK =
  /\bno (?:specific |actual |concrete |real |particular )?(?:user )?(?:question|request|task|instruction|ask)\b|\b(?:didn'?t|did not|doesn'?t|does not|doesnt) (?:include|contain|have|come with)(?:[^.\n]{0,30})\b(?:question|request|task|instruction)\b|\b(?:there'?s|there is|there isn'?t|isn'?t|not) (?:a |an |any )?(?:specific |actual |concrete )?(?:coding )?(?:request|task|question|instruction)\b|\brather than (?:a |an )?(?:specific |actual )?(?:task|question|request|instruction)\b|\bwithout (?:an? |any )?(?:actual |specific |concrete |real )?(?:user )?(?:request|question|task|instruction)\b/i;
// "your message contains only the system prompt and tool definitions without an actual
// user request yet" — names the payload without using the word "pasted".
const ONLY_SETUP_CONTENT =
  /\b(?:message|prompt|input|request|text|turn|content)\b[^.\n]{0,40}\b(?:contains|includes|has|carries|consists of|is just)\b[^.\n]{0,20}\b(?:only|just|merely)\b[^.\n]{0,120}\b(?:system prompt|system instructions|instructions|rules|tool (?:definitions|schemas|calls|setup)|tools|placeholder|template|boilerplate)\b/i;
// The model blaming the prompt for being cut short — seen live: "The system
// instructions are incomplete (truncated mid-skill list) and no user task was provided yet."
const TRUNCATED_PROMPT =
  /\b(?:truncated|incomplete|cut (?:off|short))\b/i;
// "your message only includes placeholder rules", "the prompt is just a template"
const PLACEHOLDER_INPUT =
  /\b(?:message|prompt|input|content|request|text)\b[^.\n]{0,40}\b(?:only|just|merely) (?:includes|contains|has|consists of|lists)\b[^.\n]{0,60}\b(?:placeholder|generic|rules|instructions|headers|template|formatting|metadata|a list|boilerplate)\b|\bonly (?:includes|contains|consists of)\b[^.\n]{0,50}\b(?:placeholder|generic|rules|instructions|template|boilerplate)\b/i;

const WAITING_FOR_TASK =
  /\bwhat would you like (?:me to|help|to do|to work on|to start with|to tackle|to build)|\bwhere would you like (?:me )?to (?:start|begin)|\bwhat should we (?:work on|do|start with)|\bwhat task should we\b|\bhow would you like me to (?:help|proceed|assist)|\bhow can i (?:help|assist|best help)|\blet me know what you'?d like|\blet me know (?:what|how) you'?d like|\bwhat do you want me to do with (?:it|this|these|that)|\bthere'?s no (?:specific )?(?:question|request|task|instruction)|\bno question (?:was|is) (?:asked|included)|\bready (?:when|whenever) you are\b/i;
// Asking the user to supply the task, without the word "pasted".
const SHARE_REQUEST =
  /\bshare what you'?d like to|\btell me what you'?d like to|\blet me know what you'?d like to|\bshare (?:what|how) you'?d like|\bwhat you'?d like (?:me )?to (?:inspect|run|modify|do|build|fix|change|write)\b|\bpoint me at\b|\bwhat are you (?:working on|trying to (?:do|build|accomplish))\b/i;

/**
 * The reply blames the incoming turn rather than answering it.
 *
 * Kept as a list so each phrasing family is documented by its own line; a detector
 * that only knew "pasted" missed two live variants ("instructions are incomplete",
 * "only includes placeholder rules").
 */
const INPUT_BLAMED = [PASTED_LOOKS_LIKE, PASTED_NOUN, PASTED_CONTAINS, MISSING_TASK, TRUNCATED_PROMPT, PLACEHOLDER_INPUT, ONLY_SETUP_CONTENT];

// A bare acknowledgment that only asks which task to run, with no work in it:
// "Understood. Let me know which repository … you'd like to inspect, debug, or modify."
// "Ready. What repository, file, or task would you like to inspect or work on?"
const ACK_ONLY_OPEN =
  /^\s*(?:understood|got it|certainly|of course|happy to help|i'?m ready|i am ready|ready|sure|okay|ok|great|sounds good)\b/i;
const ASKS_FOR_TARGET =
  /\b(?:what|which) (?:repository|repos?|files?|tasks?|projects?|codebase|director(?:y|ies)|commands?)\b[^.\n]{0,100}\b(?:would you like|you'?d like|do you want)\b|\blet me know (?:which|what|where|how)\b[^.\n]{0,100}\b(?:you'?d like|you would like)\b/i;
// Any of these means the reply reports work, so an ask tacked on the end is not a stub.
const DID_WORK =
  /\b(?:done|fixed|updated|changed|created|added|removed|wrote|ran|executed|result|output|line \d+)\b/i;

function isBareTaskRequest(t) {
  return (
    t.length <= 400 &&
    ACK_ONLY_OPEN.test(t) &&
    ASKS_FOR_TARGET.test(t) &&
    !/```/.test(t) &&
    !DID_WORK.test(t)
  );
}

/**
 * True when a reply is the "I was handed pasted material" boilerplate rather than an
 * answer to the request. Short-reply bound keeps a long real answer that happens to
 * discuss pasted prompts from being retried.
 */
export function isConfusedReplyText(text) {
  if (typeof text !== "string") return false;
  const t = text.trim();
  if (!t || t.length > 800) return false;
  // "pasted X without a question" is self-sufficient: the reply states both halves.
  if (PASTED_NO_TASK.test(t)) return true;
  // A stub that only asks for a target needs no blame phrase to be useless.
  if (isBareTaskRequest(t)) return true;
  const blamesInput = INPUT_BLAMED.some((re) => re.test(t));
  if (!blamesInput) return false;
  // Blaming the input only counts as confused when the reply then asks which task to run:
  // an answer that explains the prompt but still does the work keeps its body.
  return WAITING_FOR_TASK.test(t) || SHARE_REQUEST.test(t);
}

// A raw tool envelope reaching the wire means the executor could not parse it (wrong
// nonce, unknown tool, truncated block) and protocol debris leaked to the user.
const RAW_TOOL_OPEN = /<tool(?:_call)?\s[^<>]*>/i;

/**
 * True when a reply carries an unparsed `<tool …>` block. Markup inside a code fence is
 * someone's example, not debris, so fenced regions are ignored first. An inline mention in
 * prose ("use the format <tool …><command>cmd</command></tool>") is also not debris; the
 * block must open the reply or span multiple lines.
 */
export function isLeakedToolMarkupText(text) {
  if (typeof text !== "string") return false;
  const t = text.trim();
  if (!t || t.length > 8000) return false;
  const unfenced = t.replace(/```[\s\S]*?```/g, "");
  const open = RAW_TOOL_OPEN.exec(unfenced);
  if (!open) return false;
  const rest = unfenced.slice(open.index);
  if (!/<\/tool/.test(rest)) return false;
  // Protocol debris at the very top, or a multi-line envelope sitting mid-reply.
  return unfenced.slice(0, open.index).trim() === "" || /\n[\s\S]{0,4000}<\/tool/.test(rest);
}

/** Both failure shapes call for the same action: drop the reply and ask elsewhere. */
export function isRetryableWebReplyText(text) {
  return isConfusedReplyText(text) || isLeakedToolMarkupText(text);
}

// Providers that answer through a web UI mirror rather than an API.
export const WEB_MIRROR_PROVIDERS = new Set([
  "gemini-web",
  "chatgpt-web",
  "grok-web",
  "deepseek-web",
  "muse-web",
  "perplexity-web",
  "uc-web",
  "veoaifree-web",
]);

// Only the head of a reply is needed: the boilerplate opens the answer. Buffering past
// this many bytes means it is a real answer, so the stream is released untouched.
const PROBE_BYTES = 64 * 1024;

function pickText(body) {
  if (!body || typeof body !== "object") return "";
  const choice = body.choices?.[0];
  const content = choice?.message?.content ?? choice?.delta?.content ?? body.content;
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content.map((p) => (typeof p === "string" ? p : p?.text || "")).join("");
  }
  // Claude messages wire
  if (Array.isArray(body.content)) {
    return body.content.map((p) => (typeof p === "string" ? p : p?.text || "")).join("");
  }
  return "";
}

function pickSSEText(buf) {
  let text = "";
  for (const line of buf.split("\n")) {
    if (!line.startsWith("data:")) continue;
    const payload = line.slice(5).trim();
    if (!payload || payload === "[DONE]") continue;
    let obj;
    try {
      obj = JSON.parse(payload);
    } catch {
      continue;
    }
    text += pickText(obj);
    if (obj?.delta?.text) text += obj.delta.text;
    if (obj?.delta?.thinking) continue;
    if (text.length > PROBE_BYTES) return text;
  }
  return text;
}

/**
 * Drop a "pasted material" reply and ask the next account instead. `state.retries` counts
 * the dropped replies for this request; once `maxRetries` is spent the caller surfaces an
 * error rather than the boilerplate. The failed account is excluded so the retry reaches a
 * different web session (same page → same confusion).
 */
export async function settleConfusedReply({ result, provider, credentials, exclude, state = { retries: 0 }, log, maxRetries = 1 }) {
  if (!WEB_MIRROR_PROVIDERS.has(provider) || !result?.response) {
    return { retry: false, response: result?.response };
  }
  const probe = await inspectConfusedReply(result.response).catch(() => ({ confused: false, response: result.response }));
  if (!probe.confused) return { retry: false, response: probe.response ?? result.response };
  if (state.retries >= maxRetries) return { retry: false, response: result.response, stuck: true };
  state.retries += 1;
  if (exclude) exclude.add(credentials?.connectionId);
  log?.warn?.("FALLBACK", `⇄ ACC:${credentials?.connectionName} CONFUSED REPLY (echoed prompt) → NEXT ACCOUNT`);
  return { retry: true, response: null };
}

/**
 * Read as much of a reply as needed to decide whether it is the "pasted material"
 * boilerplate. Non-stream bodies are parsed whole; stream bodies are buffered only up
 * to PROBE_BYTES and then handed back intact.
 *
 * Returns `{ confused, response }` — `response` is always a usable Response with an
 * unread body (the buffered head is replayed in front of the remainder).
 */
export async function inspectConfusedReply(response) {
  if (!response?.body) return { confused: false, response };
  const contentType = response.headers?.get?.("content-type") || "";

  if (!contentType.includes("text/event-stream")) {
    let raw;
    try {
      raw = await response.clone().text();
    } catch {
      return { confused: false, response };
    }
    let body = null;
    try {
      body = JSON.parse(raw);
    } catch {
      return { confused: false, response };
    }
    if (!isRetryableWebReplyText(pickText(body))) return { confused: false, response };
    return { confused: true, response: null };
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  const chunks = [];
  let buf = "";
  let buffered = 0;
  let done = false;
  while (buffered < PROBE_BYTES) {
    const { value, done: end } = await reader.read();
    if (end) {
      done = true;
      break;
    }
    chunks.push(value);
    buffered += value.byteLength;
    buf += decoder.decode(value, { stream: true });
    if (isRetryableWebReplyText(pickSSEText(buf))) {
      await reader.cancel().catch(() => {});
      return { confused: true, response: null };
    }
  }
  if (done) buf += decoder.decode();

  // Not confused: replay the buffered head, then continue the upstream body as-is.
  const replay = new ReadableStream({
    async start(controller) {
      if (chunks.length) for (const chunk of chunks) controller.enqueue(chunk);
      if (done) {
        controller.close();
        return;
      }
      try {
        for (;;) {
          const { value, done: end } = await reader.read();
          if (end) break;
          controller.enqueue(value);
        }
        controller.close();
      } catch (error) {
        controller.error(error);
      }
    },
    cancel(reason) {
      return reader.cancel(reason).catch(() => {});
    },
  });

  return {
    confused: false,
    response: new Response(replay, { status: response.status, statusText: response.statusText, headers: response.headers }),
  };
}
