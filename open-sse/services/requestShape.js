/**
 * Request-shape normalization helpers for combo dispatch.
 *
 * Constraints are keyed by (provider, model). Unknown constraint => fail-open:
 * the original request body is returned unchanged (no clamp, no strip, no skip).
 */

import { parseModel, resolveProviderAlias } from "./model.js";
import { estimateRequestPromptTokens, getEffectivePromptLimit, parsePromptLimitFromError, registerPromptLimit } from "./contextLimitPrecheck.js";
import { getCapabilitiesForModel } from "../providers/capabilities.js";

const SHAPE_CONSTRAINTS = new Map();

function normalizeKey(provider, model) {
  if (!provider || !model) {
    // Allow callers to pass a single "provider/model" string as `model`.
    if (typeof provider === "string" && provider.includes("/") && !model) {
      const parsed = parseModel(provider);
      if (parsed.provider && parsed.model) return normalizeKey(parsed.provider, parsed.model);
    }
    return "";
  }
  const canonicalProvider = resolveProviderAlias(String(provider)).toLowerCase();
  return `${canonicalProvider}/${String(model).toLowerCase()}`;
}

function emptyConstraint() {
  return {
    provider: null,
    model: null,
    maxTokensCap: null,
    promptTokenLimit: null,
    toolsSupported: null,
    source: null,
    learnedAt: null,
    updatedAt: null,
  };
}

export function clearShapeConstraints() {
  SHAPE_CONSTRAINTS.clear();
}

export function registerShapeConstraint(provider, model, constraint = {}) {
  // Support registerShapeConstraint("provider/model", constraint) shorthand.
  if (model && typeof model === "object" && !constraint) {
    constraint = model;
    const parsed = parseModel(provider);
    if (parsed.provider && parsed.model) {
      provider = parsed.provider;
      model = parsed.model;
    }
  }

  const key = normalizeKey(provider, model);
  if (!key) return false;

  const existing = SHAPE_CONSTRAINTS.get(key) || { ...emptyConstraint(), provider: String(provider).toLowerCase(), model: String(model) };
  const next = { ...existing };
  if (constraint && typeof constraint === "object") {
    if (constraint.maxTokensCap !== undefined) next.maxTokensCap = normalizePositiveOrNull(constraint.maxTokensCap);
    if (constraint.promptTokenLimit !== undefined) next.promptTokenLimit = normalizePositiveOrNull(constraint.promptTokenLimit);
    if (constraint.toolsSupported !== undefined) next.toolsSupported = normalizeBooleanOrNull(constraint.toolsSupported);
    if (constraint.source !== undefined) next.source = constraint.source || null;
    if (constraint.learnedAt !== undefined) next.learnedAt = constraint.learnedAt || null;
    if (constraint.updatedAt !== undefined) next.updatedAt = constraint.updatedAt || null;
  }
  next.updatedAt = next.updatedAt || new Date().toISOString();
  if ((next.source === "learned" || next.source === "length-learned") && !next.learnedAt) {
    next.learnedAt = new Date().toISOString();
  }

  // Also mirror learned prompt limits into the existing context-limit registry so
  // applyContextLimitPrecheck and getEffectivePromptLimit stay consistent.
  if (next.promptTokenLimit && constraint?.source === "learned") {
    try {
      // Lazy import avoided by direct module import at top would create cycle? contextLimitPrecheck has no requestShape import.
    } catch {}
  }

  // Keep the legacy context-limit registry in sync for learned prompt limits.
  if (next.promptTokenLimit && constraint?.source === "learned") {
    try { registerPromptLimit(provider, model, next.promptTokenLimit, "learned"); } catch { /* fail-open */ }
  }
  SHAPE_CONSTRAINTS.set(key, next);
  return true;
}

function normalizePositiveOrNull(value) {
  if (value === null || value === undefined) return null;
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) return null;
  return Math.floor(n);
}

function normalizeBooleanOrNull(value) {
  if (value === null || value === undefined) return null;
  return Boolean(value);
}

export function getShapeConstraint(provider, model) {
  // Support getShapeConstraint("provider/model").
  if (typeof provider === "string" && provider.includes("/") && !model) {
    const parsed = parseModel(provider);
    if (parsed.provider && parsed.model) {
      provider = parsed.provider;
      model = parsed.model;
    }
  }
  const key = normalizeKey(provider, model);
  if (!key) return null;
  const stored = SHAPE_CONSTRAINTS.get(key);
  if (stored) return { ...stored };

  // Fall back to capability-derived constraints (catalog) when no explicit registration.
  try {
    const caps = getCapabilitiesForModel(provider, model);
    if (!caps) return null;
    const derived = {
      provider: String(provider).toLowerCase(),
      model: String(model),
      maxTokensCap: caps.maxOutput > 0 ? caps.maxOutput : null,
      promptTokenLimit: caps.contextWindow > 0 ? caps.contextWindow : null,
      toolsSupported: typeof caps.tools === "boolean" ? caps.tools : null,
      source: "catalog",
      learnedAt: null,
      updatedAt: null,
    };
    // Only expose derived constraint when at least one field is known.
    if (derived.maxTokensCap || derived.promptTokenLimit || derived.toolsSupported !== null) {
      return derived;
    }
  } catch {
    // fail-open
  }
  return null;
}

export function parseMaxTokensCapFromError(errorText) {
  if (typeof errorText !== "string" || !errorText) return null;
  const patterns = [
    /max_tokens(?:[^0-9]{0,40})?(?:must be|at most|<=|≤)?[^0-9]{0,40}(\d+)/i,
    /max_tokens.*?at most (\d+)/i,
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

// ---------------------------------------------------------------------------
// Length-stop output-cap learning (silent finish_reason=length truncation).
//
// Spec 041 learned output caps only from HTTP 400 max_tokens errors. Free /
// routed upstreams instead often truncate with HTTP 200 + finish_reason
// "length" at a real per-model output ceiling far below the advertised catalog
// maxOutput (the commandcode gateway ceiling is 200k; the underlying :free
// provider may stop at ~10-18k). Pi then misreads output << 200k as
// context-pressure and runs a compact-and-retry whose summary hits the same
// ceiling. We observe those terminal length stops and register a learned
// maxTokensCap so requests clamp and /v1/models publishes an honest limit.
// ---------------------------------------------------------------------------

// A length stop with less output than this is treated as context-fill / aborted
// noise rather than a real output cap. Silent context overflow (MiMo-style)
// leaves ~0 output; a genuine output-cap cut is a sizeable partial generation.
const LENGTH_LEARN_MIN_OUTPUT = 2048;
// Provider must stop this far below the requested ceiling before we trust the
// cut as the provider's own cap (vs. a clamp we already set). Also makes
// re-learning idempotent: once requests are clamped to the learned cap,
// output ~= requested and the margin test fails.
const LENGTH_LEARN_MARGIN_RATIO = 0.1;
const LENGTH_LEARN_MARGIN_FLOOR = 256;

export function isLengthFinishReason(reason) {
  if (reason === null || reason === undefined) return false;
  const r = String(reason).toLowerCase();
  return r === "length"
    || r === "max_tokens"
    || r === "max_output_tokens"
    || r === "max_completion_tokens";
}

/**
 * Pure decision: infer a provider-enforced output cap from a terminal
 * length-truncated response. Returns the integer cap to learn, or null when the
 * signal is missing/ambiguous (not a length stop, tiny/empty output, our own
 * requested clamp, or context-window pressure).
 *
 * @param {object} f
 * @param {string} [f.finishReason] terminal finish/stop reason
 * @param {number} [f.outputTokens] completion/output tokens generated
 * @param {number} [f.promptTokens] prompt/input tokens (pressure guard)
 * @param {number} [f.requestedMaxTokens] max_tokens/max_completion_tokens sent
 * @param {number} [f.contextWindow] advertised context window (pressure guard)
 * @returns {number|null}
 */
export function computeLengthCap(fields = {}) {
  try {
    const {
      finishReason,
      outputTokens,
      promptTokens = 0,
      requestedMaxTokens,
      contextWindow,
    } = fields || {};
    if (!isLengthFinishReason(finishReason)) return null;

    const out = Number(outputTokens);
    if (!Number.isFinite(out) || out < LENGTH_LEARN_MIN_OUTPUT) return null;

    const requested = Number(requestedMaxTokens);
    if (!Number.isFinite(requested) || requested <= 0) return null;

    // Stopped within the margin of what we asked: we hit a known/requested limit,
    // not a lower provider ceiling. Far below => provider imposed its own cap.
    const margin = Math.max(LENGTH_LEARN_MARGIN_FLOOR, Math.floor(requested * LENGTH_LEARN_MARGIN_RATIO));
    if (out > requested - margin) return null;

    // Input already fills the advertised window: this is context/silent-overflow
    // truncation, not an output cap. Don't learn a misleading low output limit.
    const ctx = Number(contextWindow);
    const prompt = Number(promptTokens) || 0;
    if (Number.isFinite(ctx) && ctx > 0 && prompt > 0 && prompt + out >= ctx * 0.98) {
      return null;
    }

    return Math.floor(out);
  } catch {
    return null;
  }
}

/**
 * Register a length-learned output cap. Fail-open; only tightens an already
 * known cap, never raises an existing tighter/authoritative one. Supports
 * learnCapFromLengthStop("provider/model", fields) shorthand.
 *
 * @returns {number|null} cap registered, or null when nothing learned/changed.
 */
export function learnCapFromLengthStop(provider, model, fields = {}) {
  try {
    // Shorthand: ("provider/model", fields). Mirrors registerShapeConstraint.
    if (model && typeof model === "object" && (fields === undefined || Object.keys(fields).length === 0)) {
      fields = model;
      const parsed = parseModel(provider);
      if (parsed.provider && parsed.model) {
        provider = parsed.provider;
        model = parsed.model;
      }
    }
    if (!provider || !model || typeof model !== "string") return null;

    const cap = computeLengthCap(fields);
    if (!cap) return null;

    const existing = getShapeConstraint(provider, model);
    const prevCap = Number(existing?.maxTokensCap);
    if (Number.isFinite(prevCap) && prevCap > 0 && cap >= prevCap) return null;

    registerShapeConstraint(provider, model, { maxTokensCap: cap, source: "length-learned" });
    return cap;
  } catch {
    return null;
  }
}

function pickDetailFinishReason(resp) {
  if (!resp || typeof resp !== "object") return null;
  return (
    resp.choices?.[0]?.finish_reason
    || resp.finish_reason
    || resp.stop_reason
    || resp.delta?.stop_reason
    || (resp.incomplete_details?.reason === "max_output_tokens" ? "length" : null)
    || (resp.status === "incomplete" ? "length" : null)
    || null
  );
}

/**
 * Observe a persisted request-detail record (buildRequestDetail shape) and
 * learn an output cap from a terminal length stop. Never throws.
 *
 * @returns {number|null} learned cap, or null.
 */
export function observeLengthCapFromRequestDetail(detail) {
  try {
    if (!detail || typeof detail !== "object") return null;

    const resp = detail.response || detail.providerResponse || {};
    const finishReason = pickDetailFinishReason(resp);
    if (!isLengthFinishReason(finishReason)) return null;

    const usage = (detail.tokens && typeof detail.tokens === "object") ? detail.tokens : (resp.usage || {});
    const outputTokens = usage.completion_tokens ?? usage.output_tokens
      ?? resp.usage?.completion_tokens ?? resp.usage?.output_tokens;
    const promptTokens = usage.prompt_tokens ?? usage.input_tokens
      ?? resp.usage?.prompt_tokens ?? resp.usage?.input_tokens;

    const req = detail.request || {};
    const preq = detail.providerRequest?.params || detail.providerRequest || {};
    const requestedMaxTokens = req.max_tokens ?? req.max_completion_tokens
      ?? preq.max_tokens ?? preq.max_completion_tokens ?? null;

    // Prefer the full incoming routed id ("cmc/vendor/model") so the learned key
    // matches combo dispatch; fall back to the provider/model columns.
    let provider = detail.provider;
    let model = detail.model;
    if (typeof req.model === "string" && req.model.includes("/")) {
      const parsed = parseModel(req.model);
      if (parsed.provider && parsed.model) {
        provider = parsed.provider;
        model = parsed.model;
      }
    }

    let contextWindow;
    try {
      const c = getShapeConstraint(provider, model);
      contextWindow = c?.promptTokenLimit ?? undefined;
    } catch { /* catalog unknown */ }

    return learnCapFromLengthStop(provider, model, {
      finishReason,
      outputTokens,
      promptTokens,
      requestedMaxTokens,
      contextWindow,
    });
  } catch {
    return null;
  }
}

/**
 * Explicitly learned/registered maxTokensCap for publishing (/v1/models).
 * Returns null for purely catalog-derived limits so callers keep static
 * capabilities unless a real observed/400-learned cap exists.
 */
export function getLearnedMaxTokensCap(provider, model) {
  try {
    const c = getShapeConstraint(provider, model);
    if (c && c.source && c.source !== "catalog" && Number.isFinite(Number(c.maxTokensCap))) {
      return Number(c.maxTokensCap);
    }
  } catch { /* fail-open */ }
  return null;
}

export function normalizeRequestForModel(body, model, providerArg = null) {
  try {
    if (!body || typeof body !== "object") return body;

    let provider = providerArg;
    let modelName = model;
    if (typeof model === "string" && model.includes("/") && !providerArg) {
      const parsed = parseModel(model);
      if (parsed.provider && parsed.model) {
        provider = parsed.provider;
        modelName = parsed.model;
      }
    }

    const constraint = getShapeConstraint(provider, modelName);
    // Unknown constraint => fail-open, original body unchanged.
    if (!constraint) return body;

    const known =
      constraint.maxTokensCap !== null ||
      constraint.promptTokenLimit !== null ||
      constraint.toolsSupported !== null;
    if (!known) return body;

    // Prompt limit skip check.
    const estimatedTokens = estimateRequestPromptTokens(body);
    const effectivePromptLimit =
      constraint.promptTokenLimit !== null
        ? constraint.promptTokenLimit
        : getEffectivePromptLimit(provider, modelName);

    if (
      effectivePromptLimit &&
      estimatedTokens > 0 &&
      estimatedTokens > effectivePromptLimit
    ) {
      return { skip: true, reason: "prompt_limit", model: modelName, provider, estimatedTokens, limit: effectivePromptLimit };
    }

    let changed = false;
    const next = { ...body };

    // max_tokens clamp.
    if (
      constraint.maxTokensCap !== null &&
      next.max_tokens !== undefined &&
      Number.isFinite(Number(next.max_tokens)) &&
      Number(next.max_tokens) > constraint.maxTokensCap
    ) {
      next.max_tokens = constraint.maxTokensCap;
      changed = true;
    }
    // Some providers use max_completion_tokens.
    if (
      constraint.maxTokensCap !== null &&
      next.max_completion_tokens !== undefined &&
      Number.isFinite(Number(next.max_completion_tokens)) &&
      Number(next.max_completion_tokens) > constraint.maxTokensCap
    ) {
      next.max_completion_tokens = constraint.maxTokensCap;
      changed = true;
    }

    // Tool strip.
    if (constraint.toolsSupported === false && (Array.isArray(next.tools) || next.tool_choice !== undefined)) {
      delete next.tools;
      delete next.tool_choice;
      delete next.functions;
      changed = true;
    }

    if (!changed) return body;
    return next;
  } catch {
    // Fail-open.
    return body;
  }
}
