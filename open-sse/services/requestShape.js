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
  if (next.source === "learned" && !next.learnedAt) next.learnedAt = new Date().toISOString();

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
