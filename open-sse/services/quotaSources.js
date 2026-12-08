/**
 * open-sse/services/quotaSources.js
 *
 * Resolves HOW quota can be read for one provider, from provider registry
 * metadata ONLY (features.usage / features.usageApikey / features.usageRateLimit).
 *
 * Constitution §IV: capability is registry-driven, never a hardcoded provider
 * list. This module reads the REGISTRY (the source array), not the built
 * PROVIDERS map — buildTransport() in open-sse/providers/index.js does not copy
 * `features` into PROVIDERS[providerId], so features are only visible on the
 * registry entry itself.
 *
 * Pure metadata resolution: no network, no credentials, no side effects.
 */

import REGISTRY from "../providers/registry/index.js";

/** @typedef {'account-quota'|'rate-limit-header'|'unavailable'} QuotaSource */

export const QUOTA_SOURCE = Object.freeze({
  ACCOUNT_QUOTA: "account-quota",
  RATE_LIMIT_HEADER: "rate-limit-header",
  UNAVAILABLE: "unavailable",
});

/** Fixed reason vocabulary for `unavailable` (see contracts/quota-response.md). */
export const UNAVAILABLE_REASON = Object.freeze({
  NO_PUBLIC_ENDPOINT: "no_public_endpoint",
  ADMIN_KEY_REQUIRED: "admin_key_required",
  WEB_ONLY: "web_only",
  NO_REQUEST_SEEN_YET: "no_request_seen_yet",
});

const BY_ID = new Map(REGISTRY.map((entry) => [entry.id, entry]));

/** @param {string} providerId */
export function getRegistryEntry(providerId) {
  if (!providerId) return null;
  return BY_ID.get(providerId) || null;
}

/** All active provider ids (transport truthy AND not hidden) — registry order. */
export function activeProviderIds() {
  return REGISTRY
    .filter((entry) => entry.transport && entry.hidden !== true)
    .map((entry) => entry.id);
}

/**
 * Resolve the single quota source for a provider.
 * @param {string} providerId
 * @returns {{provider: string, source: QuotaSource, category: string|null}}
 */
export function resolveQuotaSource(providerId) {
  const entry = getRegistryEntry(providerId);
  if (!entry) {
    return { provider: providerId, source: QUOTA_SOURCE.UNAVAILABLE, category: null };
  }

  const features = entry.features || {};

  // Header-only wins: a provider that declares its only real signal is
  // rate-limit response headers must never be labelled account-quota.
  if (features.usageRateLimit === true) {
    return { provider: entry.id, source: QUOTA_SOURCE.RATE_LIMIT_HEADER, category: entry.category || null };
  }

  // A declared usage endpoint (better if readable with a stored API key).
  if (features.usage === true || features.usageApikey === true) {
    return { provider: entry.id, source: QUOTA_SOURCE.ACCOUNT_QUOTA, category: entry.category || null };
  }

  return { provider: entry.id, source: QUOTA_SOURCE.UNAVAILABLE, category: entry.category || null };
}

/**
 * Why a provider has no readable quota source. Only meaningful when
 * resolveQuotaSource() returned `unavailable`.
 * @param {string} providerId
 * @returns {string} one of UNAVAILABLE_REASON values
 */
export function resolveUnsupportedReason(providerId) {
  const entry = getRegistryEntry(providerId);
  if (!entry) return UNAVAILABLE_REASON.NO_PUBLIC_ENDPOINT;

  // Web-session-cookie providers expose quota only inside a logged-in web
  // dashboard — reading it would need scraping an operator's browser session.
  if (entry.category === "webCookie") return UNAVAILABLE_REASON.WEB_ONLY;

  // Providers whose documented usage endpoint needs an admin/organization key
  // rather than the stored per-user key. Declared in the registry, never guessed.
  if (entry.features?.usageAdminKey === true) return UNAVAILABLE_REASON.ADMIN_KEY_REQUIRED;

  return UNAVAILABLE_REASON.NO_PUBLIC_ENDPOINT;
}
