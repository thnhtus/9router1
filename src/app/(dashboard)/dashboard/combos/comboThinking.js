// Pure UI helpers for per-member thinking pickers (spec 047).
// Kept framework-free so they can be unit-tested without a DOM.
import { getThinkingLevels } from "open-sse/providers/thinkingLevels.js";
import { parseModel } from "open-sse/services/model.js";

/**
 * Options for a member's thinking dropdown: ["Auto", ...validLevels].
 * Returns null when the model does not support thinking (UI shows disabled "—").
 */
export function thinkingOptionsForModel(model, getCaps) {
  let parsed;
  try {
    parsed = parseModel(model);
  } catch {
    return null;
  }
  const provider = parsed?.provider;
  const modelId = parsed?.model;
  let levels = null;
  try {
    levels = getThinkingLevels(provider, modelId);
  } catch {
    levels = null;
  }
  if ((!Array.isArray(levels) || levels.length === 0) && typeof getCaps === "function") {
    // Fallback: if capabilities explicitly say reasoning is supported but levels could not be
    // resolved, we still can't invent levels — treat as unsupported.
    return null;
  }
  if (!Array.isArray(levels) || levels.length === 0) return null;
  return ["Auto", ...levels];
}

/** Member label: "model (level)" when a specific level is configured; otherwise plain model. */
export function modelLabelWithLevel(model, level) {
  if (!level || level === "auto" || level === "Auto") return model;
  return `${model} (${level})`;
}

/**
 * On model change, keep the previous level only if it is still valid for the new model;
 * otherwise fall back to Auto (null).
 * @param {string|null} prevLevel
 * @param {string|null} provider
 * @param {string} model
 */
export function reconcileThinkingForModel(prevLevel, provider, model) {
  if (!prevLevel || prevLevel === "auto" || prevLevel === "Auto") return null;
  try {
    const levels = getThinkingLevels(provider, model);
    if (Array.isArray(levels) && levels.includes(prevLevel)) return prevLevel;
  } catch {
    // fall through
  }
  return null;
}

/**
 * Build rows for the combo editor: one row per member model with its thinking picker state.
 * @returns {{model: string, level: string|null, options: string[]|null, disabled: boolean}[]}
 */
export function buildMemberThinkingRows(models, thinking, getCaps) {
  const map = thinking && typeof thinking === "object" && !Array.isArray(thinking) ? thinking : {};
  return (Array.isArray(models) ? models : []).map((model) => {
    const raw = map[model];
    const level = typeof raw === "string" && raw !== "auto" && raw !== "Auto" ? raw : null;
    const options = thinkingOptionsForModel(model, getCaps);
    return { model, level, options, disabled: !options };
  });
}
