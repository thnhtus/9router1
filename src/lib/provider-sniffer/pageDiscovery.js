// Same-site billing/pricing/FAQ/docs page discovery (spec 051).

import { assertPublicUrl } from "@/shared/utils/ssrfGuard.js";

const BILLING_KEYWORDS = [
  { term: "pricing", weight: 10 },
  { term: "price", weight: 8 },
  { term: "plan", weight: 7 },
  { term: "billing", weight: 10 },
  { term: "payment", weight: 9 },
  { term: "credit", weight: 7 },
  { term: "free", weight: 5 },
  { term: "faq", weight: 6 },
  { term: "docs", weight: 4 },
  { term: "documentation", weight: 4 },
  { term: "signup", weight: 5 },
  { term: "sign-up", weight: 5 },
  { term: "account", weight: 3 },
];

const ASSET_EXT_RE = /\.(?:png|jpe?g|gif|svg|webp|ico|css|js|mjs|woff2?|ttf|eot|pdf|zip|tar|gz|mp4|webm|mp3)$/i;

function registrableHost(hostname) {
  const host = String(hostname || "").toLowerCase().replace(/^www\./, "").replace(/\.+$/, "");
  const parts = host.split(".").filter(Boolean);
  if (parts.length <= 2) return host;
  // Simple heuristic for common 2-label TLDs like co.uk / com.vn
  const lastTwo = parts.slice(-2).join(".");
  if (/^(co|com|org|net|ac|gov)\.[a-z]{2}$/.test(lastTwo) && parts.length >= 3) {
    return parts.slice(-3).join(".");
  }
  return parts.slice(-2).join(".");
}

function isSameSite(candidateHost, allowedRoots) {
  const root = registrableHost(candidateHost);
  return allowedRoots.has(root);
}

function scoreLink(urlObj, text) {
  const hay = `${urlObj.pathname} ${urlObj.search} ${text || ""}`.toLowerCase();
  let score = 0;
  for (const { term, weight } of BILLING_KEYWORDS) {
    if (hay.includes(term)) score += weight;
  }
  return score;
}

/**
 * Discover up to `maxExtra` same-site billing-related URLs from already-fetched pages.
 */
export function discoverSameSiteBillingUrls({ baseUrls = [], pages = [], maxExtra = 2 } = {}) {
  if (maxExtra <= 0) return [];
  const selected = new Set();
  const allowedRoots = new Set();

  for (const raw of baseUrls) {
    if (!raw) continue;
    try {
      const u = new URL(raw);
      u.hash = "";
      selected.add(u.toString());
      allowedRoots.add(registrableHost(u.hostname));
    } catch {
      // ignore invalid base url
    }
  }

  if (allowedRoots.size === 0) return [];

  const scored = new Map();
  for (const page of pages) {
    const pageUrl = page?.url;
    const links = Array.isArray(page?.links) ? page.links : [];
    for (const link of links) {
      const href = typeof link === "string" ? link : link?.href;
      const text = typeof link === "string" ? "" : link?.text || "";
      if (!href || typeof href !== "string") continue;
      const trimmed = href.trim();
      if (!trimmed || trimmed.startsWith("#") || /^(mailto|tel|javascript|data):/i.test(trimmed)) {
        continue;
      }
      let resolved;
      try {
        resolved = new URL(trimmed, pageUrl || undefined);
      } catch {
        continue;
      }
      if (resolved.protocol !== "http:" && resolved.protocol !== "https:") continue;
      if (ASSET_EXT_RE.test(resolved.pathname)) continue;
      resolved.hash = "";
      if (!isSameSite(resolved.hostname, allowedRoots)) continue;
      try {
        assertPublicUrl(resolved.toString());
      } catch {
        continue;
      }
      const norm = resolved.toString();
      if (selected.has(norm)) continue;
      const s = scoreLink(resolved, text);
      if (s <= 0) continue;
      const prev = scored.get(norm);
      if (!prev || s > prev.score) {
        scored.set(norm, { url: norm, score: s });
      }
    }
  }

  return [...scored.values()]
    .sort((a, b) => b.score - a.score || a.url.localeCompare(b.url))
    .slice(0, maxExtra)
    .map((entry) => entry.url);
}
