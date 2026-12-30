// Fail-open source fetch chain for Provider Sniffer (spec 051).
// Ordered chain: browser -> hosted reader (r.jina.ai) -> static HTTP fetch.
// Optional rescue: configured 9router web-fetch gateway provider.

import { assertPublicUrl } from "@/shared/utils/ssrfGuard.js";
import { redactSecrets } from "./htmlEvidence.js";

const BROWSER_UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

/**
 * Synchronous literal SSRF check before any outbound fetch.
 */
export function assertFetchableUrl(rawUrl) {
  let parsed;
  try {
    parsed = new URL(String(rawUrl || "").trim());
  } catch {
    throw new Error(`Invalid URL: ${rawUrl}`);
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error(`Blocked URL protocol: ${parsed.protocol}`);
  }
  assertPublicUrl(parsed.toString());
  const trimmed = String(rawUrl || "").trim();
  if (parsed.pathname === "/" && !parsed.search && !trimmed.replace(/#.*$/, "").endsWith("/")) {
    return `${parsed.protocol}//${parsed.host}`;
  }
  return parsed.toString();
}

function cleanError(err) {
  const msg = err?.message || String(err || "unknown error");
  return redactSecrets(msg).slice(0, 300);
}

export async function fetchViaBrowser(url, ctx = {}) {
  if (typeof ctx.renderLocalText !== "function") return null;
  const text = await ctx.renderLocalText(url);
  if (!text || !text.trim()) return null;
  return { text: text.trim(), via: "browser", isHtml: false, finalUrl: url };
}

export async function fetchViaReader(url, ctx = {}) {
  const fetchFn = ctx.fetchFn || globalThis.fetch;
  const res = await fetchFn(`https://r.jina.ai/${url}`, {
    headers: { "User-Agent": BROWSER_UA },
    signal: AbortSignal.timeout(ctx.readerTimeoutMs || 30000),
  });
  if (!res?.ok) {
    const status = res?.status || 0;
    const err = new Error(`reader HTTP ${status}`);
    err.status = status;
    throw err;
  }
  const text = await res.text();
  if (!text || !text.trim()) return null;
  return { text: text.trim(), via: "reader", isHtml: false, finalUrl: url };
}

export async function fetchViaStatic(url, ctx = {}) {
  const fetchFn = ctx.fetchFn || globalThis.fetch;
  const res = await fetchFn(url, {
    headers: { "User-Agent": BROWSER_UA },
    signal: AbortSignal.timeout(ctx.staticTimeoutMs || 12000),
  });
  if (!res?.ok) {
    const status = res?.status || 0;
    const err = new Error(`static HTTP ${status}`);
    err.status = status;
    throw err;
  }
  const finalUrl = res.url && res.url !== url ? assertFetchableUrl(res.url) : url;
  const html = await res.text();
  if (!html || !html.trim()) return null;
  return { text: html, via: "static", isHtml: true, finalUrl };
}

/**
 * Optional rescue using configured 9router web-fetch gateway providers.
 * Any missing config or failure returns null so the free path always works.
 */
export async function fetchViaConfiguredGateway(url, ctx = {}) {
  try {
    const fetchUrl = assertFetchableUrl(url);
    const { handleFetchCore } = await import("open-sse/handlers/fetch/index.js");
    const { getProviderCredentials } = await import("@/sse/services/auth.js");
    const { AI_PROVIDERS, resolveProviderId } = await import("@/shared/constants/providers.js");

    const candidates = Array.isArray(ctx.gatewayProviders)
      ? ctx.gatewayProviders
      : ["firecrawl", "tavily", "exa", "jina-reader"];

    for (const rawProvider of candidates) {
      try {
        const providerId = typeof resolveProviderId === "function" ? resolveProviderId(rawProvider) || rawProvider : rawProvider;
        const creds = await getProviderCredentials(providerId);
        if (!creds || creds.allRateLimited) continue;
        const providerConfig = AI_PROVIDERS?.[providerId] || {};
        const result = await handleFetchCore({
          url: fetchUrl,
          format: "markdown",
          maxCharacters: ctx.maxChars || 12000,
          provider: providerId,
          providerConfig,
          credentials: creds,
        });
        const text = result?.data?.content?.text;
        if (result?.success && typeof text === "string" && text.trim()) {
          return { text: text.trim(), via: `gateway:${providerId}`, isHtml: false, finalUrl: fetchUrl };
        }
      } catch {
        // try next gateway provider
      }
    }
  } catch {
    // gateway unavailable — degrade to free path
  }
  return null;
}

/**
 * Fetch a single source using ordered fail-open chain: browser -> reader -> static.
 * Returns { ok, url, requestedUrl, via, status, text, isHtml, chars, fetchedAt, error? }.
 */
export async function fetchSource(rawUrl, ctx = {}) {
  const fetchedAt = new Date().toISOString();
  let url;
  try {
    url = assertFetchableUrl(rawUrl);
  } catch (err) {
    return {
      ok: false,
      url: String(rawUrl || ""),
      requestedUrl: String(rawUrl || ""),
      via: "none",
      status: "blocked",
      text: "",
      isHtml: false,
      chars: 0,
      fetchedAt,
      error: cleanError(err),
    };
  }

  let firstError = null;
  let sawEmpty = false;
  const maxEntryChars = ctx.maxEntryChars || 20000;

  const steps = [
    () => fetchViaBrowser(url, ctx),
    () => fetchViaReader(url, ctx),
    () => fetchViaStatic(url, ctx),
  ];

  for (const step of steps) {
    try {
      const res = await step();
      if (res && res.text) {
        const clipped = res.text.slice(0, maxEntryChars);
        return {
          ok: true,
          url: res.finalUrl || url,
          requestedUrl: url,
          via: res.via,
          status: "ok",
          text: clipped,
          isHtml: Boolean(res.isHtml),
          chars: clipped.length,
          fetchedAt,
        };
      }
      if (res && !res.text) sawEmpty = true;
    } catch (err) {
      if (!firstError) firstError = cleanError(err);
    }
  }

  // Optional gateway rescue when caller enables auto/enhanced rescue.
  if (ctx.allowGatewayRescue) {
    const rescued = await fetchViaConfiguredGateway(url, ctx);
    if (rescued?.text) {
      const clipped = rescued.text.slice(0, maxEntryChars);
      return {
        ok: true,
        url: rescued.finalUrl || url,
        requestedUrl: url,
        via: rescued.via,
        status: "ok",
        text: clipped,
        isHtml: false,
        chars: clipped.length,
        fetchedAt,
      };
    }
  }

  return {
    ok: false,
    url,
    requestedUrl: url,
    via: "none",
    status: firstError ? "failed" : sawEmpty ? "empty" : "failed",
    text: "",
    isHtml: false,
    chars: 0,
    fetchedAt,
    error: firstError || (sawEmpty ? "empty response" : "all retrieval methods returned no content"),
  };
}
