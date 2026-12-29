// Finish/stop reason enums. Pure data — mapping LOGIC lives in concerns/finishReason.js.

// OpenAI finish_reason values (the hub format; shared across all response translators).
export const OPENAI_FINISH = {
  STOP: "stop",
  LENGTH: "length",
  TOOL_CALLS: "tool_calls",
  CONTENT_FILTER: "content_filter",
  // DeepSeek/OpenAI-compatible capacity terminal: HTTP 200 with empty choices when the
  // upstream is out of capacity. Treated as a retryable abnormal finish, not a clean stop.
  INSUFFICIENT_SYSTEM_RESOURCE: "insufficient_system_resource",
};

// Claude stop_reason values.
export const CLAUDE_STOP = {
  END_TURN: "end_turn",
  MAX_TOKENS: "max_tokens",
  TOOL_USE: "tool_use",
  STOP_SEQUENCE: "stop_sequence",
  // Anthropic's API-level refusal (streaming classifier / ToS). Arrives in
  // message_delta with zero output tokens; stop_details carries the reason.
  REFUSAL: "refusal",
};

// OpenAI Responses API terminal statuses and response.incomplete_details.reason values.
export const RESPONSES_STATUS = {
  COMPLETED: "completed",
  INCOMPLETE: "incomplete",
  FAILED: "failed",
};
export const RESPONSES_INCOMPLETE_REASON = {
  MAX_OUTPUT_TOKENS: "max_output_tokens",
  CONTENT_FILTER: "content_filter",
};

// Gemini finishReason values.
export const GEMINI_FINISH = {
  STOP: "STOP",
  MAX_TOKENS: "MAX_TOKENS",
  SAFETY: "SAFETY",
  RECITATION: "RECITATION",
  BLOCKLIST: "BLOCKLIST",
  PROHIBITED_CONTENT: "PROHIBITED_CONTENT",
  // Abort reasons that Google returns with HTTP 200 and empty/partial content. These are
  // NOT mapped to a distinct client finish_reason (that would break OpenAI-format clients);
  // the empty-content failover keys on absence of content, not on these names. Listed so the
  // set below can classify them and so logs can name them.
  MALFORMED_FUNCTION_CALL: "MALFORMED_FUNCTION_CALL",
  UNEXPECTED_TOOL_CALL: "UNEXPECTED_TOOL_CALL",
  OTHER: "OTHER",
};

// Client-format (post-translation) finish_reasons whose empty output is LEGITIMATE and would
// recur on every candidate — so an empty stream ending in one of these must NOT be retried.
// The empty-content failover retries every other content-less finish by default (fail-open).
export const NO_RETRY_EMPTY_FINISH = new Set([OPENAI_FINISH.CONTENT_FILTER]);

// Terminal reasons that mark a retryable capacity/abnormal/incomplete end rather than a
// clean completion. Structural "no usable output / incomplete tool call" is decided by the
// callers (emptyFailover, streamingHandler); this only names reasons that are never a
// successful terminal. Compared case-insensitively.
export const RETRYABLE_ABNORMAL_FINISH_REASONS = new Set([
  OPENAI_FINISH.INSUFFICIENT_SYSTEM_RESOURCE, // insufficient_system_resource
  "other",                                    // unknown/abnormal hub finish (observed: pi "finish_reason: other")
  RESPONSES_STATUS.FAILED,                     // failed
  RESPONSES_STATUS.INCOMPLETE,                 // incomplete (without a length detail)
  GEMINI_FINISH.MALFORMED_FUNCTION_CALL.toLowerCase(), // malformed_function_call
  GEMINI_FINISH.UNEXPECTED_TOOL_CALL.toLowerCase(),    // unexpected_tool_call
]);

// Legitimate safety/block terminals: the empty/blocked output is intentional and must NOT
// be retried, cooled as a credential fault, or turned into a manufactured gateway error.
const _lower = (...vals) => vals.map((v) => String(v).toLowerCase());
export const NON_RETRYABLE_SAFETY_FINISH_REASONS = new Set(_lower(
  OPENAI_FINISH.CONTENT_FILTER,
  CLAUDE_STOP.REFUSAL,
  GEMINI_FINISH.SAFETY,
  GEMINI_FINISH.RECITATION,
  GEMINI_FINISH.BLOCKLIST,
  GEMINI_FINISH.PROHIBITED_CONTENT,
  RESPONSES_INCOMPLETE_REASON.CONTENT_FILTER,
));

// Terminals that represent a normal, completed turn (including truncation).
const CLEAN_TERMINAL_REASONS = new Set([
  "stop", "end_turn", "tool_calls", "tool_use", "length", "max_tokens",
  "max_output_tokens", "stop_sequence", "completed",
]);

// True when a post-translation/raw terminal reason is a retryable abnormal/capacity end.
// Safety blocks, no-retry empties and clean terminals return false. Unknown arbitrary
// reasons are conservative (false); the explicitly observed abnormal vocabulary is covered.
export function isRetryableAbnormalFinish(reason) {
  if (!reason) return false;
  const key = String(reason).toLowerCase();
  if (NON_RETRYABLE_SAFETY_FINISH_REASONS.has(key)) return false;
  if (NO_RETRY_EMPTY_FINISH.has(reason) || NO_RETRY_EMPTY_FINISH.has(key)) return false;
  if (CLEAN_TERMINAL_REASONS.has(key)) return false;
  return RETRYABLE_ABNORMAL_FINISH_REASONS.has(key);
}
