/**
 * Pre-check & adaptive prompt-token limit registry for combo dispatch.
 *
 * Keeps small-context models (e.g. GitHub Copilot's 12,288-token cap on
 * gpt-3.5-turbo-0613 / gpt-4o-mini) in combos for small requests while
 * skipping or demoting them when a prompt clearly exceeds their limit.
 */

import { parseModel, resolveProviderAlias } from "./model.js";
import { getCapabilitiesForModel } from "../providers/capabilities.js";

const CHARS_PER_TEXT_TOKEN = 4;
const CHARS_PER_SCHEMA_TOKEN = 5;
const MESSAGE_OVERHEAD_CHARS = 12;

// Safety margins around heuristic token estimation:
// - Below TIGHT_RATIO * limit: definitely fits, keep original order.
// - Between TIGHT_RATIO and SKIP_RATIO * limit: ambiguous, demote behind roomier models.
// - Above SKIP_RATIO * limit: clearly oversized, skip before dispatch (unless all fail).
export const CONTEXT_TIGHT_RATIO = 0.85;
export const CONTEXT_SKIP_RATIO = 1.25;

// Known per-provider prompt token caps where global model defaults (e.g. 128K/200K)
// are higher than what the provider actually enforces.
const PROVIDER_PROMPT_LIMIT_OVERRIDES = {
  "github/gpt-3.5-turbo-0613": 12288,
  "github/gpt-3.5-turbo": 12288,
  "github/gpt-4o-mini": 12288,
  "github/gpt-4o-mini-2024-07-18": 12288,
};

/**
 * Runtime registry keyed by normalized "provider/model".
 * @type {Map<string, { maxPromptTokens: number, source: "catalog" | "learned", updatedAt: number }>}
 */
const runtimePromptLimits = new Map();

function normalizeKey(provider, model) {
  if (!provider || !model) return "";
  const canonicalProvider = resolveProviderAlias(String(provider)).toLowerCase();
  return `${canonicalProvider}/${String(model).toLowerCase()}`;
}

/**
 * Register a known prompt token limit for a specific (provider, model).
 * Learned limits (from live 400 responses) take precedence over catalog limits.
 */
export function registerPromptLimit(provider, model, maxPromptTokens, source = "catalog") {
  const limit = Number(maxPromptTokens);
  if (!Number.isFinite(limit) || limit <= 0) return false;
  const key = normalizeKey(provider, model);
  if (!key) return false;

  const existing = runtimePromptLimits.get(key);
  if (existing && existing.source === "learned" && source !== "learned") {
    return false;
  }

  runtimePromptLimits.set(key, {
    maxPromptTokens: Math.floor(limit),
    source,
    updatedAt: Date.now(),
  });
  return true;
}

/**
 * Clear runtime prompt limits (intended for unit tests).
 */
export function clearRuntimePromptLimits() {
  runtimePromptLimits.clear();
}

/**
 * Resolve effective prompt token limit for a (provider, model) pair.
 * Priority: runtime learned/catalog > provider static override > capabilities.contextWindow.
 */
export function getEffectivePromptLimit(provider, model) {
  const key = normalizeKey(provider, model);
  if (key) {
    const runtime = runtimePromptLimits.get(key);
    if (runtime?.maxPromptTokens > 0) return runtime.maxPromptTokens;

    const override = PROVIDER_PROMPT_LIMIT_OVERRIDES[key];
    if (override > 0) return override;
  }

  const caps = getCapabilitiesForModel(provider, model);
  if (caps?.contextWindow > 0) return caps.contextWindow;
  return null;
}

/**
 * Extract numeric prompt/context token limit from an upstream 400 error message.
 * @returns {number|null}
 */
export function parsePromptLimitFromError(errorText) {
  if (typeof errorText !== "string" || !errorText) return null;

  const patterns = [
    /prompt token count of \d+ exceeds the limit of (\d+)/i,
    /exceeds? (?:the )?(?:max(?:imum)? )?(?:prompt |context )?(?:token )?limit of (\d+)/i,
    /maximum context length is (\d+) tokens/i,
    /prompt is too long:\s*\d+\s*tokens\s*>\s*(\d+)\s*maximum/i,
    /context_length_exceeded[^0-9]*(\d+)/i,
  ];

  for (const re of patterns) {
    const match = errorText.match(re);
    if (match?.[1]) {
      const parsed = Number(match[1]);
      if (Number.isFinite(parsed) && parsed > 0) return Math.floor(parsed);
    }
  }
  return null;
}

/**
 * Inspect an upstream 4xx error and, if it reports a prompt limit, cache it
 * for future requests to the same (provider, model).
 */
export function learnPromptLimitFromError(provider, model, errorText) {
  const limit = parsePromptLimitFromError(errorText);
  if (!limit) return null;
  registerPromptLimit(provider, model, limit, "learned");
  return limit;
}

function measureValueChars(val) {
  if (!val) return 0;
  if (typeof val === "string") return val.length;
  if (Array.isArray(val)) {
    let sum = 0;
    for (const item of val) {
      if (!item) continue;
      if (typeof item === "string") {
        sum += item.length;
      } else if (typeof item === "object") {
        if (typeof item.text === "string") sum += item.text.length;
        else if (typeof item.content === "string") sum += item.content.length;
        else {
          try { sum += JSON.stringify(item).length; } catch { sum += 64; }
        }
      }
    }
    return sum;
  }
  if (typeof val === "object") {
    try { return JSON.stringify(val).length; } catch { return 64; }
  }
  return 0;
}

/**
 * Fast, dependency-free prompt token estimate across OpenAI, Responses, Anthropic, and Gemini shapes.
 */
export function estimateRequestPromptTokens(body) {
  if (!body || typeof body !== "object") return 0;

  let textChars = 0;
  let schemaChars = 0;

  if (body.system) textChars += measureValueChars(body.system);
  if (body.instructions) textChars += measureValueChars(body.instructions);
  if (body.systemInstruction) textChars += measureValueChars(body.systemInstruction);

  const list = Array.isArray(body.messages) ? body.messages
    : Array.isArray(body.input) ? body.input
    : Array.isArray(body.contents) ? body.contents
    : null;

  if (list) {
    for (const msg of list) {
      if (!msg || typeof msg !== "object") continue;
      textChars += MESSAGE_OVERHEAD_CHARS;
      textChars += measureValueChars(msg.content ?? msg.parts);
      if (msg.tool_calls) {
        try { schemaChars += JSON.stringify(msg.tool_calls).length; } catch { schemaChars += 128; }
      }
    }
  } else if (typeof body.input === "string") {
    textChars += body.input.length;
  }

  if (Array.isArray(body.tools) && body.tools.length > 0) {
    try { schemaChars += JSON.stringify(body.tools).length; } catch { schemaChars += 256; }
  }
  if (Array.isArray(body.functions) && body.functions.length > 0) {
    try { schemaChars += JSON.stringify(body.functions).length; } catch { schemaChars += 256; }
  }

  if (textChars === 0 && schemaChars === 0) return 0;
  return Math.ceil(textChars / CHARS_PER_TEXT_TOKEN + schemaChars / CHARS_PER_SCHEMA_TOKEN);
}

/**
 * Pre-check combo candidates against estimated request prompt tokens.
 *
 * @param {string[]} models
 * @param {object} body
 * @returns {{
 *   orderedModels: string[],
 *   skipped: Array<{ model: string, limit: number, estimatedTokens: number }>,
 *   demoted: Array<{ model: string, limit: number, estimatedTokens: number }>,
 *   estimatedTokens: number
 * }}
 */
export function applyContextLimitPrecheck(models, body) {
  if (!Array.isArray(models) || models.length <= 1) {
    return { orderedModels: models || [], skipped: [], demoted: [], estimatedTokens: 0 };
  }

  const estimatedTokens = estimateRequestPromptTokens(body);
  if (estimatedTokens <= 0) {
    return { orderedModels: models, skipped: [], demoted: [], estimatedTokens: 0 };
  }

  const fit = [];
  const tight = [];
  const oversized = [];
  const demoted = [];

  for (const modelStr of models) {
    const { provider, model } = parseModel(modelStr);
    const limit = getEffectivePromptLimit(provider, model);

    if (!limit || estimatedTokens < limit * CONTEXT_TIGHT_RATIO) {
      fit.push(modelStr);
    } else if (estimatedTokens <= limit * CONTEXT_SKIP_RATIO) {
      tight.push(modelStr);
      demoted.push({ model: modelStr, limit, estimatedTokens });
    } else {
      oversized.push({ model: modelStr, limit, estimatedTokens });
    }
  }

  // Guard: if every candidate looks oversized, do not drop all of them — sort by
  // highest known limit first so the request still gets a fair shot upstream.
  if (fit.length === 0 && tight.length === 0) {
    const byLargestLimit = [...oversized]
      .sort((a, b) => b.limit - a.limit)
      .map((entry) => entry.model);
    return { orderedModels: byLargestLimit, skipped: [], demoted: [], estimatedTokens };
  }

  return {
    orderedModels: [...fit, ...tight],
    skipped: oversized,
    demoted,
    estimatedTokens,
  };
}
