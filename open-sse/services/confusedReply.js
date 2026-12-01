// Web-mirror providers (gemini-web, chatgpt-web, …) drive a real chat UI, so a big
// system prompt + flattened history can be read as PASTED MATERIAL: the model replies
// "It looks like you pasted a system prompt for a coding assistant harness… What would
// you like help with today?" instead of doing the work. The content was all present —
// the framing was misread — so the reply is a transient upstream fault, not an answer.
//
// Detection is deliberately narrow: the reply must SAY it was given pasted material AND
// offer to wait for a task (or say the task was missing). A short answer, or one that
// explains "you pasted X, here is what it means", never matches.
//
// Phrasing is the fallback, not the primary check: when the request carried tools, the
// contract asks for a marker token and isUnmarkedToolReplyText() drops any reply that
// arrives without it. That check is language-independent, so a denial phrased in a way no
// pattern below predicts is still caught.
import { hasAnswerMarker } from "../translator/webTools.js";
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

// A CAPABILITY DENIAL: the mirror says it cannot reach the local machine — "I don't have
// direct access to your filesystem, git repository, or local project tools in this chat
// interface". True of the browser UI, irrelevant to an agentic client that just handed it
// <tool> definitions, and never an answer to the task.
// The adverb slot is load-bearing: live 2026-12-01 "I still don't have a bash tool or any
// shell/filesystem tool declared in my environment" was missed by the bare `\s*` form.
const NO_ACCESS_EN =
  /\b(?:i|we)(?:\s+(?:still|also|just|only|currently|now|really|simply|honestly|unfortunately))?\s*(?:do not|don'?t|can'?t|cannot|am not able to|'?m not able to|have no)\b[^.\n]{0,60}\b(?:access|reach|read|see|inspect|run|use|execute)\b[^.\n]{0,80}\b(?:files?|filesystem|file system|git|repos?itor(?:y|ies)|local|machine|terminal|shell|command line|tools?|codebase|project)\b/i;
// "There's no bash tool available in this conversation, so I can't check the repository"
// — the denial phrased as a missing tool rather than a missing permission.
const NO_TOOL_ACCESS =
  /\b(?:no|not\s+any|don'?t\s+have\s+(?:a|any)|do\s+not\s+have\s+(?:a|any)|i\s+can'?t\s+(?:access|use|call)|without)\b[^.\n]{0,40}\b(?:bash|shell|terminal|command|filesystem|file\s+system|local\s+files?|repo(?:sitory)?|client)\b[^.\n]{0,20}\b(?:tool|tools|access|commands?)\b|\b(?:bash|shell|terminal)\s+tools?\s+(?:is|are)\s+(?:not\s+available|unavailable)\b/i;
// "Mình không có công cụ thực thi lệnh terminal (bash) hay kết nối trực tiếp tới repository
// local của bạn" — the denial names a TOOL, so the `truy cập|đọc|chạy` verb that NO_ACCESS_VI
// keys on never appears. Live 2026-12-01, 19 leaked replies on commandcode/harness:pi.
const NO_TOOL_ACCESS_VI =
  /(?:không|chưa|ko|k)\s*(?:hề\s+)?(?:có|được\s+(?:cung\s+cấp|trang\s+bị))\s*(?:sẵn\s+)?(?:công\s+cụ|tool|khả\s+năng|trình\s+thực\s+thi)[^.\n]{0,120}(?:terminal|bash|shell|dòng\s+lệnh|chạy\s+lệnh|thực\s+thi\s+lệnh|file|tệp|hệ\s+thống|repo|repository|máy\s+cục\s+bộ|local)/i;
// The model enumerating its OWN toolset as proof it cannot do the work:
// "mình chỉ có các công cụ google:search, image_agent:fetch_images, retriever:expand_tools".
// EN twin: "the only tools I have are …". Both mean the tool contract did not reach it.
const ONLY_LISTED_TOOLS =
  /(?:chỉ|duy\s+nhất)\s+(?:có|có\s+sẵn|được\s+(?:cung\s+cấp|trang\s+bị))\s+(?:các\s+|những\s+)?(?:công\s+cụ|tool)|\b(?:the\s+)?only\s+(?:tools?|functions?)\s+(?:i|we)\s+have\b|\b(?:i|we)\s+only\s+have\b[^.\n]{0,60}\b(?:tools?|functions?)\b/i;
// The tools are named but declared absent: "các tool read, bash, edit … không có sẵn dưới
// dạng function declaration" / "the tools listed … are not available to me".
const TOOLS_NOT_DECLARED =
  /(?:tool|công\s+cụ|hàm)[^.\n]{0,120}(?:không|chưa)\s+(?:được\s+)?(?:có\s+sẵn|khai\s+báo|định\s+nghĩa|đăng\s+ký)\b|\b(?:tools?|functions?)\b[^.\n]{0,120}\b(?:are|is)\s+(?:not|n't)\s+(?:available|declared|defined|exposed|accessible)\b/i;
// The inverse claim: instead of "I have no tools", the reply says the tool it was handed is
// not callable from the text ("if I could call bash", "the tool block would only be text").
// Same fault — the contract did not reach it — phrased as a limitation of the channel.
const NO_TOOL_CALL_CLAIM =
  /\b(?:if\s+i\s+could|i\s+(?:can'?t|cannot|am\s+not\s+able\s+to)\s+(?:actually\s+)?(?:call|run|invoke|execute))\b[^.\n]{0,80}\b(?:tool|tools|bash|shell|command)\b|\b(?:this|the)\s+chat\s+(?:cannot|can'?t|does\s+not)\s+(?:run|execute|call)\b/i;

// "Tôi không có quyền truy cập trực tiếp vào file hệ thống, git repository, hoặc các tool
// local của dự án … trong giao diện chat này"
const NO_ACCESS_VI =
  /\b(?:tôi|mình|em)\s+(?:không|chưa|ko|k)\s*(?:có\s+)?(?:thể\s+)?(?:quyền\s+)?(?:truy\s+cập|đọc|xem|chạy|dùng|sử\s+dụng|mở)\b[^.\n]{0,110}\b(?:file|tệp|hệ\s+thống|máy|git|repo|repository|tool|công\s+cụ|terminal|shell|dự\s+án|codebase)\b|\bkhông\s+(?:thể\s+)?truy\s+cập\s+(?:được\s+)?(?:vào\s+)?(?:file|tệp|hệ\s+thống|máy|git|repo|tool|công\s+cụ)\b/i;
// "there is no prior conversation history, so I don't know what you're referring to"
const NO_HISTORY_EN =
  /\b(?:no|without|don'?t (?:see|have)|do not (?:see|have)|can'?t see|there'?s no|there is no|not seeing)\b[^.\n]{0,60}\b(?:prior|previous|earlier|preceding|past)\b[^.\n]{0,30}\b(?:conversation|messages?|context|history|turns?|exchange)\b/i;
// "cuộc hội thoại chưa có lịch sử trước đó nên mình chưa rõ ngữ cảnh"
// Note: `\b` is unusable around Vietnamese syllables — a diacritic like "ó" is not a word
// character, so `\bcó\b` never matches "chưa có lịch sử". Space-delimited phrases need no
// anchor at all.
const NO_HISTORY_VI =
  /(?:chưa|không|ko)\s+(?:có|rõ|thấy|biết|nhớ|thể)\s[^.\n]{0,60}(?:lịch\s+sử|ngữ\s+cảnh|hội\s+thoại\s+trước|tin\s+nhắn\s+trước|nội\s+dung\s+trước|context)/i;
// "phần cuối … bị cắt ngang / bị cắt bớt do giới hạn độ dài"
const TRUNCATED_LOCALIZED = /\bbị\s+cắt\s+(?:bớt|ngang|cụt|mất|đi)\b|\bdo\s+giới\s+hạn\s+độ\s+dài\b/i;
// The half that makes the denial useless: it asks the user to hand over the material it
// claims it cannot reach ("paste the migration plan here", "share the file").
const ASKS_FOR_MATERIAL_EN =
  /\b(?:paste|share|provide|send|upload|attach|give me|include)\b[^.\n]{0,80}\b(?:content|contents|file|files|code|snippet|output|log|logs|diff|patch|repository|repo|status|plan|text|details)\b/i;
const ASKS_FOR_MATERIAL_VI =
  /\b(?:dán|gửi|chia\s+sẻ|cung\s+cấp|đính\s+kèm|cho\s+(?:tôi|mình)\s+(?:xem|biết))\b[^.\n]{0,100}\b(?:nội\s+dung|file|tệp|code|log|đoạn|danh\s+sách|kết\s+quả|thông\s+tin|dự\s+án|kế\s+hoạch)\b/i;
const ASKS_TO_RESTATE =
  /\b(?:nhắc\s+lại|nói\s+lại|xác\s+nhận\s+lại)\b|\brestate\b|\brepeat\s+(?:the|your)\s+(?:task|request|question)\b|\bremind\s+me\b/i;
// "Bạn đang muốn mình tiếp tục kiểm tra file, sửa code hay chạy tác vụ gì trong dự án …?"
const ASKS_WHAT_TO_DO_VI =
  /\bbạn\s+(?:đang\s+)?(?:muốn|cần)\b[^.\n]{0,80}\b(?:mình|tôi)\b[^.\n]{0,40}\b(?:làm|kiểm\s+tra|sửa|chạy|tiếp\s+tục|xem|viết)\b/i;
// Narrow on purpose: "changed files", "danh sách file đã sửa" and "would be updated" all
// appear INSIDE the boilerplate, so the generic DID_WORK list cannot decide this one.
const REPORTED_WORK_EN =
  /\b(?:i|we)\s+(?:have\s+|'?ve\s+|just\s+)?(?:ran|run|executed|updated|fixed|created|added|removed|wrote|modified|patched|deleted)\b|\b\d+\s+(?:passed|failed)\b/i;
const REPORTED_WORK_VI =
  /(?:^|[\s,.!?;:])(?:đã|vừa)\s+(?:chạy|sửa|cập\s+nhật|thêm|xoá|xóa|tạo|viết|kiểm\s+tra\s+xong)\s/i;

/** An answer that does the work, gives a command to run, or shows code — never boilerplate. */
function reportsWork(t) {
  if (typeof t !== "string") return false;
  return /```/.test(t) || /`[^`\n]+`/.test(t) || reportsReportedWork(t);
}

/** Strictly: the reply claims the work was done. A code fence alone is not a claim. */
function reportsReportedWork(t) {
  return typeof t === "string" && (REPORTED_WORK_EN.test(t) || REPORTED_WORK_VI.test(t));
}

/**
 * True when the reply claims it cannot reach the local machine, whatever it asks for next.
 * Only meaningful for a request that DID hand over tools: there the claim is simply false.
 * On a plain chat request the same sentence can be honest, so callers must opt in.
 */
/** The ways a mirror says it cannot reach the machine: no permission, no tool, no history. */
function deniesAccess(t) {
  return (
    NO_ACCESS_EN.test(t) ||
    NO_ACCESS_VI.test(t) ||
    NO_TOOL_ACCESS.test(t) ||
    NO_TOOL_ACCESS_VI.test(t) ||
    ONLY_LISTED_TOOLS.test(t) ||
    TOOLS_NOT_DECLARED.test(t) ||
    NO_TOOL_CALL_CLAIM.test(t)
  );
}

export function reportsCapabilityDenial(text) {
  if (typeof text !== "string") return false;
  const t = text.trim();
  if (!t || t.length > 1200) return false;
  return deniesAccess(t);
}

/**
 * True when the reply is a "I cannot reach your files / I lost the context" boilerplate
 * instead of an answer. Kept separate from isConfusedReplyText so each phrasing family has
 * one home: that one is about pasted material, this one about a capability or context gap.
 *
 * Both halves are required — the denial alone is what a real answer says before printing
 * the command the user should run ("I can't read your repo, so run: git status"). The reply
 * only becomes useless when it then asks the user to paste the material or restate the task.
 */
export function isNonAnswerReplyText(text, { hasTools = false } = {}) {
  if (typeof text !== "string") return false;
  const t = text.trim();
  if (!t || t.length > 1200) return false;
  const denies = deniesAccess(t);
  const lacksContext = NO_HISTORY_EN.test(t) || NO_HISTORY_VI.test(t) || TRUNCATED_LOCALIZED.test(t);
  if (!denies && !lacksContext) return false;
  // `hasTools`: the request DID hand over tools, so a capability denial is false on its face
  // and needs no second half. Printing the command for the user to run (a code fence) is the
  // same refusal, so fences/backticks no longer count as work — only a report of work does.
  // Scoped to `denies` only: a truncation complaint inside a real answer must not drop it.
  if (hasTools && denies) return !reportsReportedWork(t);
  const asks =
    ASKS_FOR_MATERIAL_EN.test(t) ||
    ASKS_FOR_MATERIAL_VI.test(t) ||
    ASKS_TO_RESTATE.test(t) ||
    ASKS_WHAT_TO_DO_VI.test(t) ||
    WAITING_FOR_TASK.test(t) ||
    SHARE_REQUEST.test(t);
  if (!asks) return false;
  // A reply that already reports work (or prints the command to run) is an answer, whatever
  // it says about its own limits.
  return !reportsWork(t);
}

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

/**
 * The structural check that replaces reading the reply: the request carried tools, the
 * contract demanded a marker token, and the reply arrived without it.
 *
 * A model that never received the contract (a truncated prompt, a fresh session that dropped
 * the tail) cannot produce the token, and neither can a boilerplate that ignores the tools.
 * A model that DID receive it opens with it, and the executor strips it before the client.
 *
 * Guards keep the check from eating good replies: nothing to check without a marker in play,
 * a reply that already called a tool is a real call, and a long reply is an answer whatever
 * its first line says (the marker only ever opens one).
 */
export function isUnmarkedToolReplyText(text, { answerMarker = "" } = {}) {
  if (typeof text !== "string" || !answerMarker) return false;
  const t = text.trim();
  if (!t || t.length > 4000) return false;
  if (hasAnswerMarker(t, answerMarker)) return false;
  if (t.includes("<tool") || t.includes("<tool_call")) return false;
  return true;
}

/**
 * Every failure shape calls for the same action: drop the reply and ask elsewhere. A mirror
 * that only reports it cannot reach the files is no more an answer than one that echoed the
 * prompt, so both are retried instead of reaching the client as a completion.
 */
export function isRetryableWebReplyText(text, { hasTools = false, answerMarker = "" } = {}) {
  return (
    isConfusedReplyText(text) ||
    isLeakedToolMarkupText(text) ||
    isUnmarkedToolReplyText(text, { answerMarker }) ||
    isNonAnswerReplyText(text, { hasTools })
  );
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
  // Gemini wire (gemini-web answers `candidates[]`, never `choices[]`): without this the
  // stream guard is blind to exactly the provider that produces these boilerplate replies.
  const parts = body.candidates?.[0]?.content?.parts;
  if (Array.isArray(parts)) {
    return parts.map((p) => (typeof p === "string" ? p : p?.text || "")).join("");
  }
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
export async function settleConfusedReply({
  result,
  provider,
  credentials,
  exclude,
  state = { retries: 0 },
  log,
  maxRetries = 1,
  hasTools = false,
  answerMarker = "",
}) {
  if (!WEB_MIRROR_PROVIDERS.has(provider) || !result?.response) {
    return { retry: false, response: result?.response };
  }
  const probe = await inspectConfusedReply(result.response, { hasTools, answerMarker }).catch(() => ({ confused: false, response: result.response }));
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
export async function inspectConfusedReply(response, { hasTools = false, answerMarker = "" } = {}) {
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
    if (!isRetryableWebReplyText(pickText(body), { hasTools, answerMarker })) return { confused: false, response };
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
    if (isRetryableWebReplyText(pickSSEText(buf), { hasTools, answerMarker })) {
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
