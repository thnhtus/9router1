// In-memory TTL + LRU cache for Provider Sniffer page evidence (spec 051).
// Never persisted to SQLite; every operation is fail-safe.

const TRACKING_PARAMS = new Set(["ref", "gclid", "fbclid", "mc_cid", "mc_eid"]);

export function normalizeCacheUrl(rawUrl) {
  try {
    const u = new URL(String(rawUrl || "").trim());
    u.hostname = u.hostname.toLowerCase();
    u.hash = "";
    for (const key of [...u.searchParams.keys()]) {
      const lower = key.toLowerCase();
      if (lower.startsWith("utm_") || TRACKING_PARAMS.has(lower)) {
        u.searchParams.delete(key);
      }
    }
    const entries = [...u.searchParams.entries()].sort(([a], [b]) => a.localeCompare(b));
    u.search = "";
    for (const [k, v] of entries) u.searchParams.append(k, v);
    if (u.pathname === "/" && !u.search) {
      return `${u.protocol}//${u.host}`;
    }
    return u.toString();
  } catch {
    return String(rawUrl || "").trim();
  }
}

export function createEvidenceCache({
  ttlHours = 12,
  maxEntries = 256,
  maxChars = 20000,
  now = () => Date.now(),
} = {}) {
  const store = new Map();
  const ttlMs = Math.max(1, Number(ttlHours) || 12) * 3600 * 1000;
  const cap = Math.max(1, Number(maxEntries) || 256);
  const charCap = Math.max(100, Number(maxChars) || 20000);

  function evictExpired(currentTime) {
    for (const [k, entry] of store.entries()) {
      if (currentTime > entry.expiresAt) store.delete(k);
    }
  }

  function evictOldest() {
    while (store.size > cap) {
      let oldestKey = null;
      let oldestAt = Infinity;
      for (const [k, entry] of store.entries()) {
        if (entry.fetchedAt < oldestAt) {
          oldestAt = entry.fetchedAt;
          oldestKey = k;
        }
      }
      if (oldestKey === null) break;
      store.delete(oldestKey);
    }
  }

  return {
    get(url) {
      try {
        const key = normalizeCacheUrl(url);
        const entry = store.get(key);
        if (!entry) return null;
        if (now() > entry.expiresAt) {
          store.delete(key);
          return null;
        }
        return { text: entry.text, via: entry.via, fetchedAt: entry.fetchedAt, chars: entry.chars };
      } catch {
        return null;
      }
    },

    set(url, value) {
      try {
        if (!value || typeof value.text !== "string") return false;
        const key = normalizeCacheUrl(url);
        const currentTime = now();
        evictExpired(currentTime);
        const text = value.text.slice(0, charCap);
        store.set(key, {
          text,
          via: String(value.via || "unknown"),
          fetchedAt: currentTime,
          expiresAt: currentTime + ttlMs,
          chars: text.length,
        });
        evictOldest();
        return true;
      } catch {
        return false;
      }
    },

    has(url) {
      try {
        const key = normalizeCacheUrl(url);
        const entry = store.get(key);
        if (!entry) return false;
        if (now() > entry.expiresAt) {
          store.delete(key);
          return false;
        }
        return true;
      } catch {
        return false;
      }
    },

    clear() {
      try {
        store.clear();
      } catch {
        // fail-safe
      }
    },

    size() {
      return store.size;
    },
  };
}
