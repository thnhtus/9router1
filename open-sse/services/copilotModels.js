/**
 * GitHub Copilot model catalog fetcher.
 *
 * Calls Copilot's `GET /models` endpoint to get the live catalog for an
 * authenticated account, so `/v1/models` reflects what the account can
 * actually use (e.g. newly shipped `claude-opus-4.8`, `gpt-5.5`) instead of
 * the hand-maintained static registry, which inevitably lags behind.
 *
 * Returns chat-capable models the account can actually invoke, plus the list
 * it cannot (so the dashboard can explain the gap). Embeddings, policy-disabled
 * models and — because the catalog lists models the account is not entitled to —
 * models rejected by the entitlement probe are excluded from `models`.
 */

import { proxyAwareFetch } from "../utils/proxyFetch.js";
import { GITHUB_COPILOT } from "../config/appConstants.js";
import { refreshCopilotToken } from "./tokenRefresh.js";
import { probeCopilotModels } from "./copilotProbe.js";
import { registerPromptLimit } from "./contextLimitPrecheck.js";

const MODELS_URL = "https://api.githubcopilot.com/models";
const FETCH_TIMEOUT_MS = 10_000;
// The catalog + entitlement probes together cost ~2s; keep the entry far
// shorter than that so /v1/models does not crawl on every model-picker open.
const CACHE_TTL_MS = 5 * 60 * 1000; // 5 minutes per credential

/** @type {Map<string, { expiresAt: number, models: any[], unavailable: any[] }>} */
const catalogCache = new Map();

/**
 * How much of the account's live catalog to advertise. Stored per connection as
 * `providerSpecificData.copilotModelPolicy`:
 *   entitled (default) - only the models this account can actually invoke
 *   catalog            - every chat model the live catalog lists (probing skipped)
 *   manual             - leave it to the connection's `enabledModels` list
 */
export const COPILOT_MODEL_POLICIES = ["entitled", "catalog", "manual"];

export function copilotModelPolicy(credentials) {
  const raw = credentials?.providerSpecificData?.copilotModelPolicy;
  return COPILOT_MODEL_POLICIES.includes(raw) ? raw : "entitled";
}

function cacheKey(credentials) {
  return credentials?.providerSpecificData?.copilotToken
    || credentials?.accessToken
    || "copilot-anonymous";
}

function buildHeaders(token) {
  return {
    "Authorization": `Bearer ${token}`,
    "Content-Type": "application/json",
    "Copilot-Integration-Id": "vscode-chat",
    "editor-version": `vscode/${GITHUB_COPILOT.VSCODE_VERSION}`,
    "editor-plugin-version": `copilot-chat/${GITHUB_COPILOT.COPILOT_CHAT_VERSION}`,
    "user-agent": GITHUB_COPILOT.USER_AGENT,
    "x-github-api-version": GITHUB_COPILOT.API_VERSION,
  };
}

async function fetchCatalogRaw(token, signal) {
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
  try {
    const response = await proxyAwareFetch(MODELS_URL, {
      method: "GET",
      headers: buildHeaders(token),
      cache: "no-store",
      signal: signal || controller.signal,
    });
    if (!response.ok) {
      const err = new Error(`Copilot /models returned ${response.status}`);
      err.status = response.status;
      throw err;
    }
    const data = await response.json();
    return Array.isArray(data?.data) ? data.data : [];
  } finally {
    clearTimeout(timeoutId);
  }
}

// Keep only chat models the account is allowed to use. The static registry
// surfaced disabled/embedding entries inconsistently; here we trust upstream.
// `supported_endpoints` is carried through because the entitlement probe (and
// the executor) need to know which endpoint the model is served on.
export function expandCatalog(raw) {
  const seen = new Set();
  const models = [];
  for (const m of raw) {
    if (!m || typeof m !== "object") continue;
    if (m.capabilities?.type !== "chat") continue;
    if (m.policy && m.policy.state !== "enabled") continue;
    const id = m.id;
    if (!id || seen.has(id)) continue;
    seen.add(id);
    const maxPromptTokens = m.capabilities?.limits?.max_prompt_tokens;
    if (Number.isFinite(maxPromptTokens) && maxPromptTokens > 0) {
      registerPromptLimit("github", id, maxPromptTokens, "catalog");
    }
    models.push({
      id,
      name: m.name || id,
      version: m.version || null,
      supportedEndpoints: Array.isArray(m.supported_endpoints) ? m.supported_endpoints : null,
      capabilities: m.capabilities || null,
    });
  }
  return models;
}

/**
 * Split the catalog into the models this account can invoke and the ones it
 * cannot. `policy.state` cannot be trusted (see copilotProbe.js): on a free
 * plan every modern model is enabled in the catalog and still answers 400
 * model_not_supported.
 *
 * @returns {Promise<{ models: object[], unavailable: object[] }>}
 */
async function splitByEntitlement(models, token, options = {}) {
  if (models.length === 0) return { models, unavailable: [] };
  const probes = await probeCopilotModels(
    models.map((m) => ({ id: m.id, supported_endpoints: m.supportedEndpoints })),
    token,
    options,
  );
  const kept = [];
  const unavailable = [];
  for (const m of models) {
    const probe = probes.get(m.id);
    if (probe?.entitled === false) {
      unavailable.push({
        id: m.id,
        name: m.name,
        reason: probe.code || "not_entitled",
        endpoint: probe.endpoint || null,
      });
    } else {
      kept.push(m);
    }
  }
  if (unavailable.length > 0) {
    options.log?.info?.(
      "COPILOT_MODELS",
      `${kept.length}/${models.length} models usable for this account (${unavailable.length} not entitled: ${unavailable
        .map((m) => m.id)
        .join(", ")})`,
    );
  }
  // Never hand an empty list to callers: that would make /v1/models fall back
  // to the stale static registry, which advertises the very models we dropped.
  return kept.length > 0 || unavailable.length === 0
    ? { models: kept, unavailable }
    : { models, unavailable: [] };
}

/**
 * Resolve the live Copilot model catalog for a connection.
 *
 * @param {object} credentials Connection record (accessToken, refreshToken,
 *   providerSpecificData {copilotToken, copilotTokenExpiresAt}).
 * @param {object} [options]
 * @param {"entitled"|"catalog"|"manual"} [options.policy] Override the
 *   connection's stored policy.
 * @param {boolean} [options.forceRefresh] Bypass the per-credential cache.
 * @param {object}  [options.log] Logger.
 * @param {function} [options.onCredentialsRefreshed] Persist a refreshed
 *   Copilot token back to your store. Called with `{ copilotToken,
 *   copilotTokenExpiresAt }` whenever a 401 triggers a refresh.
 * @returns {Promise<{ models: object[], unavailable: object[] } | null>}
 */
export async function resolveCopilotModels(credentials, options = {}) {
  const token = credentials?.providerSpecificData?.copilotToken || credentials?.accessToken;
  if (!token) {
    options.log?.debug?.("COPILOT_MODELS", "No copilotToken/accessToken; skipping live fetch");
    return null;
  }

  const key = `${cacheKey(credentials)}::${options.policy || copilotModelPolicy(credentials)}`;
  const now = Date.now();
  if (!options.forceRefresh) {
    const cached = catalogCache.get(key);
    if (cached && cached.expiresAt > now) {
      return {
        models: cached.models,
        unavailable: cached.unavailable || [],
        policy: options.policy || copilotModelPolicy(credentials),
      };
    }
  }

  let raw;
  try {
    raw = await fetchCatalogRaw(token, options.signal);
  } catch (err) {
    // A 401/403 means the Copilot token is stale — refresh from the GitHub
    // access token and retry once.
    if (err && (err.status === 401 || err.status === 403) && credentials.accessToken) {
      options.log?.info?.("COPILOT_MODELS", `Got ${err.status}; refreshing Copilot token`);
      const refreshed = await refreshCopilotToken(credentials.accessToken);
      if (refreshed?.token) {
        if (typeof options.onCredentialsRefreshed === "function") {
          try {
            await options.onCredentialsRefreshed({
              copilotToken: refreshed.token,
              copilotTokenExpiresAt: refreshed.expiresAt,
            });
          } catch (e) {
            options.log?.warn?.("COPILOT_MODELS", `onCredentialsRefreshed failed: ${e?.message || e}`);
          }
        }
        try {
          raw = await fetchCatalogRaw(refreshed.token, options.signal);
        } catch (err2) {
          options.log?.warn?.("COPILOT_MODELS", `Retry after refresh failed: ${err2?.message || err2}`);
          return null;
        }
      } else {
        options.log?.warn?.("COPILOT_MODELS", "Token refresh did not return a token");
        return null;
      }
    } else {
      options.log?.warn?.("COPILOT_MODELS", `Live model fetch failed: ${err?.message || err}`);
      return null;
    }
  }

  const catalog = expandCatalog(raw);
  if (!catalog.length) return null;
  const policy = options.policy || copilotModelPolicy(credentials);
  // "catalog" advertises the raw upstream list, so the probe (the only part of
  // this call that costs 2s) is skipped; "manual" still probes so the dashboard
  // can flag the chosen models that will 400 upstream.
  const { models, unavailable } = policy === "catalog"
    ? { models: catalog, unavailable: [] }
    : await splitByEntitlement(catalog, token, options);

  catalogCache.set(key, { expiresAt: now + CACHE_TTL_MS, models, unavailable });
  return { models, unavailable, policy };
}

export function clearCopilotModelCache() {
  catalogCache.clear();
}
