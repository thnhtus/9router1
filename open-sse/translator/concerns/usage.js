import { getCacheCapability } from "../../providers/capabilities.js";

// Build OpenAI usage object. Caller computes prompt/completion/total (provider math).
// Optional details added only when > 0 (matches existing claude/gemini/codex behavior).
export function buildUsage({ promptTokens, completionTokens, totalTokens, cachedTokens = 0, cacheCreationTokens = 0, reasoningTokens = 0 }) {
  const usage = { prompt_tokens: promptTokens, completion_tokens: completionTokens, total_tokens: totalTokens };
  if (cachedTokens > 0 || cacheCreationTokens > 0) {
    usage.prompt_tokens_details = {};
    if (cachedTokens > 0) usage.prompt_tokens_details.cached_tokens = cachedTokens;
    if (cacheCreationTokens > 0) usage.prompt_tokens_details.cache_creation_tokens = cacheCreationTokens;
  }
  if (reasoningTokens > 0) {
    usage.completion_tokens_details = { reasoning_tokens: reasoningTokens };
  }
  return usage;
}

const n = (v) => (typeof v === "number" ? v : 0);

// Read a field by name, supporting dotted paths ("prompt_tokens_details.cached_tokens")
// because several providers nest the cache counters one level down.
function pick(raw, path) {
  if (!raw || typeof raw !== "object") return 0;
  if (path in raw) return n(raw[path]);
  let cur = raw;
  for (const part of String(path).split(".")) {
    if (!cur || typeof cur !== "object") return 0;
    cur = cur[part];
  }
  return n(cur);
}

function firstField(raw, names) {
  if (!Array.isArray(names)) return 0;
  for (const name of names) {
    const v = pick(raw, name);
    if (v > 0) return v;
  }
  return 0;
}

/**
 * Generic cache-aware extractor driven by a capability `usage` record
 * ({ cached: [...], creation: [...], inputInclusive }).
 * - inputInclusive true  -> prompt already contains the cached tokens
 * - inputInclusive false -> prompt excludes them, so fold read + creation in
 * Cached + creation are clamped to prompt so a bad upstream count can never
 * produce a negative non-cached portion; the raw values are kept on `rawCache`.
 */
export function createCacheUsageExtractor(usageRecord) {
  return (raw) => {
    const input = n(raw?.inputTokens ?? raw?.input_tokens ?? raw?.prompt_tokens);
    const output = n(raw?.outputTokens ?? raw?.output_tokens ?? raw?.completion_tokens);
    const cached = firstField(raw, usageRecord?.cached);
    const creation = firstField(raw, usageRecord?.creation);
    const inclusive = usageRecord?.inputInclusive !== false;
    const prompt = inclusive ? input : input + cached + creation;
    const total = typeof raw?.totalTokens === "number" ? raw.totalTokens
      : typeof raw?.total_tokens === "number" ? raw.total_tokens
        : prompt + output;
    const out = { promptTokens: prompt, completionTokens: output, totalTokens: total };
    const clampedCached = Math.min(cached, prompt);
    const clampedCreation = Math.min(creation, Math.max(0, prompt - clampedCached));
    if (clampedCached > 0) out.cachedTokens = clampedCached;
    if (clampedCreation > 0) out.cacheCreationTokens = clampedCreation;
    if (cached !== clampedCached || creation !== clampedCreation) out.rawCache = { cached, creation };
    return out;
  };
}

// Per-provider raw token field-map + math. Returns buildUsage() args (NOT the usage object).
// Keeps each provider's exact semantics: claude/gemini fold cache+reasoning, others don't.
const USAGE_EXTRACTORS = {
  claude(raw) {
    const input = n(raw.input_tokens), output = n(raw.output_tokens);
    const cacheRead = n(raw.cache_read_input_tokens), cacheCreate = n(raw.cache_creation_input_tokens);
    const prompt = input + cacheRead + cacheCreate;
    return { promptTokens: prompt, completionTokens: output, totalTokens: prompt + output, cachedTokens: cacheRead, cacheCreationTokens: cacheCreate };
  },
  gemini(raw) {
    const cached = n(raw.cachedContentTokenCount);
    const prompt = n(raw.promptTokenCount);
    const thoughts = n(raw.thoughtsTokenCount);
    const total = n(raw.totalTokenCount);
    let candidates = n(raw.candidatesTokenCount);
    // Fallback: derive candidates from total when upstream omits it
    if (candidates === 0 && total > 0) {
      candidates = total - prompt - thoughts;
      if (candidates < 0) candidates = 0;
    }
    return { promptTokens: prompt, completionTokens: candidates + thoughts, totalTokens: total, cachedTokens: cached, reasoningTokens: thoughts };
  },
  kiro(raw) {
    const input = n(raw.inputTokens), output = n(raw.outputTokens);
    // ponytail: Amazon Q (Kiro upstream) does not expose cache fields today,
    // but pass through any cache_read/cache_creation/cached_tokens if the
    // event shape grows them later so cost tracking keeps working without
    // a second pass.
    const cached = n(raw.cache_read_input_tokens) || n(raw.cachedTokens) || n(raw.cached_tokens);
    const cacheCreation = n(raw.cache_creation_input_tokens);
    const out = { promptTokens: input, completionTokens: output, totalTokens: input + output };
    if (cached > 0) out.cachedTokens = cached;
    if (cacheCreation > 0) out.cacheCreationTokens = cacheCreation;
    return out;
  },
  ollama(raw) {
    const input = n(raw.prompt_eval_count),
      output = n(raw.eval_count),
      // prompt_eval_cached_count is a cache-read subset of prompt_eval_count
      // (Ollama reports prompt tokens cache-INCLUSIVE, matching OpenAI/Gemini).
      cached = n(raw.prompt_eval_cached_count);
    return { promptTokens: input, completionTokens: output, totalTokens: input + output, cachedTokens: cached };
  },
  // Field names come from the commandcode registry `cache.usage` record, so a new
  // upstream field is a data change, not a code change.
  commandcode: createCacheUsageExtractor(getCacheCapability("commandcode").usage),
};

// Convert provider-native usage object → OpenAI usage. Returns null if no extractor/raw.
export function toOpenAIUsage(raw, kind) {
  const extract = USAGE_EXTRACTORS[kind];
  if (!extract || !raw || typeof raw !== "object") return null;
  return buildUsage(extract(raw));
}
