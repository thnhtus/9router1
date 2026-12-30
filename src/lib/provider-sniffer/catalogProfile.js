// Curated directory profile mapping for Free-LLM catalog entries (spec 051).

function safeHttpUrl(raw) {
  if (!raw || typeof raw !== "string") return null;
  try {
    const u = new URL(raw.trim());
    if (u.protocol !== "http:" && u.protocol !== "https:") return null;
    return u.toString();
  } catch {
    return null;
  }
}

function capString(val, max) {
  if (val === null || val === undefined) return null;
  const s = String(val).trim();
  if (!s) return null;
  return s.slice(0, max);
}

/**
 * Map a raw free-llm.com catalog provider entry into a bounded CatalogDirectoryProfile (≤ 2 KB).
 */
export function buildCatalogProfile(src, catalogUpdatedAt = null) {
  if (!src || typeof src !== "object") return null;

  const needs = Array.isArray(src.needs)
    ? src.needs.map((item) => String(item || "").trim()).filter(Boolean).slice(0, 10)
    : [];

  let credits = null;
  if (typeof src.credits === "number" && Number.isFinite(src.credits)) {
    credits = src.credits;
  } else if (typeof src.credits === "string" && src.credits.trim()) {
    credits = src.credits.trim().slice(0, 120);
  }

  const profile = {
    freeTier: capString(src.free_tier, 80),
    signupRequirement: capString(src.signup_requirement, 80),
    verified: Boolean(src.verified),
    needs,
    credits,
    creditsDuration: capString(src.credits_duration, 200),
    rateLimit: capString(src.rate_limit, 300),
    dailyLimit: capString(src.daily_limit, 600),
    detailUrl: safeHttpUrl(src.url),
    catalogUpdatedAt: capString(catalogUpdatedAt, 80),
    mappedAt: new Date().toISOString(),
  };

  // Enforce ≤ 2 KB serialized cap by trimming long limit strings first.
  if (JSON.stringify(profile).length > 2048) {
    profile.dailyLimit = capString(profile.dailyLimit, 200);
    profile.rateLimit = capString(profile.rateLimit, 150);
    profile.creditsDuration = capString(profile.creditsDuration, 100);
    profile.needs = profile.needs.slice(0, 5);
  }

  return profile;
}

/**
 * Extract the curated detail page reference when present and http(s).
 */
export function catalogDetailEvidence(profile) {
  const url = safeHttpUrl(profile?.detailUrl);
  if (!url) return null;
  return { url, kind: "curated-detail" };
}

/**
 * Compact catalog reference block for the System One judge state.
 * Framed explicitly as a third-party claim to verify, never as a standalone verdict.
 */
export function formatCatalogContext(profile) {
  if (!profile || typeof profile !== "object") return "";
  const parts = [];
  if (profile.freeTier) parts.push(`free_tier=${profile.freeTier}`);
  if (profile.signupRequirement) parts.push(`signup_requirement=${profile.signupRequirement}`);
  parts.push(`verified=${Boolean(profile.verified)}`);
  if (profile.needs?.length) parts.push(`needs=${profile.needs.join(",")}`);
  if (profile.credits !== null && profile.credits !== undefined) parts.push(`credits=${profile.credits}`);
  if (profile.creditsDuration) parts.push(`credits_duration=${profile.creditsDuration}`);
  if (profile.rateLimit) parts.push(`rate_limit=${profile.rateLimit}`);
  if (profile.dailyLimit) parts.push(`daily_limit=${profile.dailyLimit}`);
  if (profile.detailUrl) parts.push(`detail_url=${profile.detailUrl}`);
  return `Catalog reference (third-party claim, verify against evidence): ${parts.join("; ")}`;
}
