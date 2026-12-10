import { UPDATER_CONFIG } from "@/shared/constants/config";

const PRESETS_API = "/api/cli-tools/presets";
const MIGRATED_KEY = "9router.cliToolEndpointPresets.migratedToDb.v1";

async function syncPresetsToDb(items) {
  try {
    await fetch(PRESETS_API, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ presets: items }),
    });
  } catch {
    // fail-open
  }
}

async function hydratePresetsFromDb() {
  if (typeof window === "undefined") return null;
  try {
    const res = await fetch(PRESETS_API, { cache: "no-store" });
    if (!res.ok) return null;
    const data = await res.json();
    return Array.isArray(data.presets) ? data.presets : null;
  } catch {
    return null;
  }
}

// Browser-local preset stores (endpoints, API keys) shared by every CLI tool card
function createStore({ storageKey, changeEvent, itemField, normalize = (v) => v, defaultName = (v) => v }) {
  const read = () => {
    if (typeof window === "undefined") return [];
    try {
      const raw = JSON.parse(window.localStorage.getItem(storageKey) || "[]");
      if (!Array.isArray(raw)) return [];
      return raw.filter((p) => p?.name && p?.[itemField]);
    } catch {
      return [];
    }
  };

  const write = (items, { skipSync = false } = {}) => {
    if (typeof window === "undefined") return;
    window.localStorage.setItem(storageKey, JSON.stringify(items));
    window.dispatchEvent(new CustomEvent(changeEvent));
    if (!skipSync) syncPresetsToDb(items).catch(() => {});
  };

  // One-time hydrate/migrate (idempotent).
  const hydrate = async () => {
    if (typeof window === "undefined") return;
    try {
      const dbPresets = await hydratePresetsFromDb();
      const local = read();
      const migrated = window.localStorage.getItem(MIGRATED_KEY) === "1";
      if (Array.isArray(dbPresets) && dbPresets.length > 0) {
        write(dbPresets.filter((p) => p?.name && p?.[itemField]), { skipSync: true });
      } else if (!migrated && local.length > 0) {
        await syncPresetsToDb(local);
        window.localStorage.setItem(MIGRATED_KEY, "1");
      } else if (Array.isArray(dbPresets)) {
        // DB empty, local empty: just mark migrated
        if (!migrated) window.localStorage.setItem(MIGRATED_KEY, "1");
      }
    } catch {
      // fail-open
    }
  };

  return {
    read,
    hydrate,
    subscribe: (handler) => {
      if (typeof window === "undefined") return () => {};
      window.addEventListener(changeEvent, handler);
      return () => window.removeEventListener(changeEvent, handler);
    },
    // Adds or replaces a preset; returns the stored name, or null when skipped
    upsert: (value, name) => {
      const v = normalize(value);
      if (!v) return null;

      const items = read();
      const existing = items.find((p) => normalize(p[itemField]) === v);
      if (existing && !name) return existing.name;

      const finalName = (name || defaultName(v)).trim();
      if (!finalName) return null;

      const next = [...items.filter((p) => p.name !== finalName && normalize(p[itemField]) !== v), { name: finalName, [itemField]: v }]
        .sort((a, b) => a.name.localeCompare(b.name));
      write(next);
      return finalName;
    },
    remove: (name) => write(read().filter((p) => p.name !== name)),
  };
}

const stripSlash = (url) => (url || "").replace(/\/+$/, "");

const endpoints = createStore({
  storageKey: "9router.cliToolEndpointPresets",
  changeEvent: "9router:endpoint-presets-changed",
  itemField: "baseUrl",
  normalize: stripSlash,
  defaultName: (url) => {
    try { return new URL(url).host; } catch { return url; }
  },
});

const apiKeys = createStore({
  storageKey: "9router.cliToolApiKeyPresets",
  changeEvent: "9router:api-key-presets-changed",
  itemField: "key",
});

export const readPresets = endpoints.read;
export const hydratePresets = endpoints.hydrate;
export const subscribePresets = endpoints.subscribe;
export const upsertPreset = endpoints.upsert;
export const deletePreset = endpoints.remove;

export const readKeyPresets = apiKeys.read;
export const subscribeKeyPresets = apiKeys.subscribe;
export const upsertKeyPreset = apiKeys.upsert;
export const deleteKeyPreset = apiKeys.remove;

// Save an applied endpoint unless it exactly matches a built-in dropdown option
export function rememberEndpoint(baseUrl, { tunnelPublicUrl, tailscaleUrl, cloudUrl } = {}) {
  const url = stripSlash(baseUrl);
  if (!url) return null;

  const builtIns = [`http://127.0.0.1:${UPDATER_CONFIG.appPort}`, tunnelPublicUrl, tailscaleUrl, cloudUrl]
    .filter(Boolean)
    .flatMap((u) => [stripSlash(u), `${stripSlash(u)}/v1`]);
  if (builtIns.includes(url)) return null;

  return upsertPreset(url);
}

export { stripSlash };
