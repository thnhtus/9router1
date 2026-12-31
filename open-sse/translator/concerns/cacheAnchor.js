// One prompt-cache policy for every provider.
//
// chatCore calls applyPromptCachePolicy AFTER translation and after the token
// savers reshaped the body, so the markers land on the final bytes. Behaviour is
// driven by the provider's capability record (registry `cache` block, read
// through getCacheCapability), never by provider-name branches:
//
//   support "no"      -> strip every marker the gateway or the client left
//   support "unknown" -> no-op: client markers pass through, we add none
//   mode "passthrough"-> keep client markers, add none
//   mode "auto"       -> anchor the remaining quota with the format helper
//
// Fail-open: any error returns the body unchanged.
import { FORMATS } from "../formats.js";
import { anchorClaudeCache, capCacheControlBlocks } from "../formats/claude.js";
import { anchorOpenRouterCache, countOpenAIMarkers } from "../formats/openai.js";

function stripOpenAIMarkers(body) {
  if (Array.isArray(body?.messages)) {
    for (const m of body.messages) {
      if (!Array.isArray(m?.content)) continue;
      for (const b of m.content) {
        if (b && typeof b === "object") delete b.cache_control;
      }
    }
  }
  if (Array.isArray(body?.tools)) {
    for (const t of body.tools) {
      if (t && typeof t === "object") delete t.cache_control;
    }
  }
}

function stripClaudeMarkers(body) {
  if (Array.isArray(body?.system)) {
    for (const b of body.system) if (b && typeof b === "object") delete b.cache_control;
  }
  if (Array.isArray(body?.tools)) {
    for (const t of body.tools) if (t && typeof t === "object") delete t.cache_control;
  }
  if (Array.isArray(body?.messages)) {
    for (const m of body.messages) {
      if (Array.isArray(m?.content)) {
        for (const b of m.content) if (b && typeof b === "object") delete b.cache_control;
      } else if (m?.content && typeof m.content === "object") {
        delete m.content.cache_control;
      }
    }
  }
}

function stripMarkers(body, format) {
  if (format === FORMATS.CLAUDE) stripClaudeMarkers(body);
  else stripOpenAIMarkers(body);
  // prompt_cache_key is ours to add, so it is ours to remove. A client-supplied
  // one is indistinguishable, but it is only a routing hint: dropping it is safe.
  if (body && typeof body === "object") delete body.prompt_cache_key;
}

function countMarkers(body, format) {
  if (format === FORMATS.CLAUDE) {
    let n = 0;
    if (Array.isArray(body?.system)) for (const b of body.system) if (b?.cache_control) n++;
    if (Array.isArray(body?.tools)) for (const t of body.tools) if (t?.cache_control) n++;
    if (Array.isArray(body?.messages)) {
      for (const m of body.messages) {
        if (Array.isArray(m?.content)) {
          for (const b of m.content) if (b?.cache_control) n++;
        } else if (m?.content && typeof m.content === "object" && m.content.cache_control) n++;
      }
    }
    return n;
  }
  return countOpenAIMarkers(body);
}

/**
 * Apply the provider's prompt-cache policy to a request body.
 *
 * @param {object} body   final request body (after translation + token savers)
 * @param {object} ctx    { provider, model, format, sessionSeed, policy, onDiagnostic }
 *                        policy = { enabled, capability } (see resolvePromptCachePolicy)
 *                        onDiagnostic(event) is a fire-and-forget sink; errors are swallowed
 * @returns {object} the same body, mutated
 */
export function applyPromptCachePolicy(body, ctx = {}) {
  if (!body || typeof body !== "object") return body;
  try {
    const { format, sessionSeed } = ctx;
    const capability = ctx.policy?.capability || {};
    const enabled = ctx.policy?.enabled !== false;
    const support = capability.support || "unknown";
    const mode = capability.mode || "passthrough";
    const marker = capability.marker || "none";

    // A provider that rejects markers gets none, whatever the client sent and
    // whatever the toggle says.
    if (support === "no" || marker === "none" && mode === "none") {
      stripMarkers(body, format);
      return body;
    }

    // Unknown capability: pass through only what the client already sent.
    if (support !== "yes") return body;

    // Passthrough providers keep client markers; we add none.
    if (mode === "passthrough") return body;

    if (!enabled) return body;

    const limit = typeof capability.markerLimit === "number" ? capability.markerLimit : Infinity;
    const clientMarkers = countMarkers(body, format);
    if (clientMarkers >= limit) {
      // Client spent the budget: fill nothing. Fire a diagnostic (never fails the request).
      try {
        ctx.onDiagnostic?.({
          event: "marker_budget_exhausted",
          provider: ctx.provider,
          model: ctx.model,
          clientMarkerCount: clientMarkers,
          limit: Number.isFinite(limit) ? limit : null,
          ts: Date.now(),
        });
      } catch {}
      // Upstream Messages API hard-rejects >4 cache_control blocks with HTTP 400.
      // Trim only when strictly over budget; at exact limit preserve client markers as-is.
      if (clientMarkers > limit && marker === "anthropic-ephemeral" && format === FORMATS.CLAUDE) {
        capCacheControlBlocks(body);
      }
      return body;
    }

    if (marker === "cache-key") {
      if (sessionSeed && !body.prompt_cache_key) body.prompt_cache_key = sessionSeed;
      return body;
    }

    if (marker === "anthropic-ephemeral") {
      if (format === FORMATS.CLAUDE) anchorClaudeCache(body);
      else anchorOpenRouterCache(body);
      return body;
    }

    return body;
  } catch {
    // Fail-open: a cache marker is an optimization, never a reason to fail a request.
    return body;
  }
}
