/**
 * GitHub Copilot per-model entitlement probe.
 *
 * Copilot's `GET /models` lists everything the client *knows about*, not what
 * the signed-in account may actually invoke. On a free / `free_limited_copilot`
 * account every modern model (claude-*, gemini-*, kimi-*, gpt-5.6/6-*) is still
 * listed with `policy.state: "enabled"` — and then answers 400
 * `{"code":"model_not_supported"}` on every request. Nothing in the catalog
 * payload (billing.restricted_to, policy, model_picker_enabled) separates the
 * two groups: verified on a free account where claude-haiku-4.5 has no
 * restriction and still fails, while gpt-4o has no restriction and works.
 *
 * So the only reliable signal is a real request. We send an empty body, which
 * costs no tokens and returns one of two shapes within ~0.3-1.2s:
 *
 *   reachable  -> 400 {"error":{"message":"messages must be non-empty"}}
 *   rejected   -> 400 {"code":"model_not_supported", ...}
 *
 * `/responses`-only models answer reachable with `invalid_request_body`, and
 * /v1/messages rejects with a JSON body too, so a non-`model_not_supported`
 * error code means the account may use the model.
 */

import { GITHUB_COPILOT } from "../config/appConstants.js";
import { proxyAwareFetch } from "../utils/proxyFetch.js";

const API_BASE = "https://api.githubcopilot.com";
const PROBE_TIMEOUT_MS = 6_000;
const PROBE_CONCURRENCY = 8;

// Copilot answers these when the model is not entitled to this account.
const NOT_ENTITLED_CODES = new Set([
  "model_not_supported",
  "model_not_available_for_integrator",
  "no_available_model_endpoints",
]);

export function buildProbeHeaders(token, extra = {}) {
  return {
    "Authorization": `Bearer ${token}`,
    "Content-Type": "application/json",
    "Copilot-Integration-Id": "vscode-chat",
    "editor-version": `vscode/${GITHUB_COPILOT.VSCODE_VERSION}`,
    "editor-plugin-version": `copilot-chat/${GITHUB_COPILOT.COPILOT_CHAT_VERSION}`,
    "user-agent": GITHUB_COPILOT.USER_AGENT,
    "x-github-api-version": GITHUB_COPILOT.API_VERSION,
    "x-vscode-user-agent-library-version": "electron-fetch",
    ...extra,
  };
}

/**
 * Pick the endpoint 9router would use for this model, mirroring
 * open-sse/executors/github.js: claude -> /v1/messages, /chat/completions when
 * the catalog lists it (or lists none), /responses for responses-only models.
 */
export function probeEndpointFor(model) {
  const id = model?.id || "";
  const endpoints = Array.isArray(model?.supported_endpoints) ? model.supported_endpoints : [];
  // `ws:/responses` entries are not HTTP endpoints.
  const http = endpoints.filter((ep) => typeof ep === "string" && ep.startsWith("/"));
  if (/claude/i.test(id)) return "/v1/messages";
  if (http.includes("/chat/completions") || http.length === 0) return "/chat/completions";
  if (http.includes("/responses")) return "/responses";
  return "/chat/completions";
}

function isEntitledErrorBody(parsed, rawText) {
  const code = parsed?.error?.code ?? parsed?.code ?? "";
  if (NOT_ENTITLED_CODES.has(code)) return { entitled: false, code };
  // A dedicated "this account has no endpoints for this model" answer.
  if (/no model endpoints available/i.test(rawText || "")) return { entitled: false, code: code || "no_available_model_endpoints" };
  return { entitled: true, code };
}

/**
 * Probe one model. Never throws: a timeout / network error returns
 * `{ entitled: true }` so a flaky network cannot silently drop a working model
 * from the catalog — the request-time 400 stays the fallback.
 *
 * @returns {Promise<{ id: string, entitled: boolean, code?: string, status?: number, error?: string }>}
 */
export async function probeCopilotModel(model, token, options = {}) {
  const id = model?.id;
  if (!id) return { id, entitled: false, code: "no_id" };
  const endpoint = probeEndpointFor(model);
  // proxyAwareFetch, not global fetch: connections that route through a proxy
  // must probe through the same path their real requests take.
  const fetchImpl = options.fetchImpl || proxyAwareFetch;
  try {
    const response = await fetchImpl(`${API_BASE}${endpoint}`, {
      method: "POST",
      headers: buildProbeHeaders(token, options.headers),
      body: JSON.stringify({ model: id }),
      signal: AbortSignal.timeout(options.timeoutMs ?? PROBE_TIMEOUT_MS),
    });
    const rawText = await response.text().catch(() => "");
    let parsed = null;
    try { parsed = rawText ? JSON.parse(rawText) : null; } catch { /* non-JSON body */ }
    const { entitled, code } = isEntitledErrorBody(parsed, rawText);
    return { id, entitled, code, status: response.status, endpoint };
  } catch (err) {
    options.log?.warn?.("COPILOT_PROBE", `${id} probe failed (${err?.message || err}); keeping it`);
    return { id, entitled: true, error: err?.message || String(err), endpoint };
  }
}

/**
 * Probe every model with a bounded worker pool; the order of the input is
 * preserved in the output so callers can keep catalog ordering.
 *
 * @returns {Promise<Map<string, { entitled: boolean, code?: string, status?: number }>>}
 */
export async function probeCopilotModels(models, token, options = {}) {
  const results = new Map();
  if (!Array.isArray(models) || models.length === 0) return results;
  const queue = models.slice();
  const concurrency = Math.min(options.concurrency ?? PROBE_CONCURRENCY, queue.length);
  const worker = async () => {
    while (queue.length) {
      const model = queue.shift();
      const result = await probeCopilotModel(model, token, options);
      if (result?.id) results.set(result.id, result);
    }
  };
  await Promise.all(Array.from({ length: concurrency }, worker));
  return results;
}
