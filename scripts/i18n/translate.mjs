#!/usr/bin/env node
/**
 * i18n dictionary filler.
 *
 *   node scripts/i18n/translate.mjs vi                 # only missing/identity keys
 *   node scripts/i18n/translate.mjs vi zh-CN th        # several locales, sequentially
 *   node scripts/i18n/translate.mjs vi --dry-run       # show the first chunk only
 *   node scripts/i18n/translate.mjs vi --limit 200     # stop after N keys
 *
 * Source of truth for the key set is `scripts/i18n/extract.mjs` (the JSX
 * itself), so the job can never invent keys the runtime will never look up.
 *
 * Safety rules (see specs/010-i18n-full-implementation/contracts/i18n-runtime.md):
 *   1. Never overwrite an existing value that is not identical to the key.
 *   2. Every `{placeholder}` in the source must survive into the translation,
 *      with the same name; otherwise the whole chunk entry is discarded.
 *   3. Persist after each chunk -> Ctrl-C loses at most one chunk.
 */
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { extractStrings, DEFAULT_DIRS } from "./extract.mjs";

const HERE = fileURLToPath(new URL(".", import.meta.url));
const repoRoot = join(HERE, "..", "..");
const LITERALS = join(repoRoot, "public", "i18n", "literals");

const PROXY_URL = (process.env.I18N_PROXY_URL || "http://127.0.0.1:20128").replace(/\/$/, "");
// Tried in order; the first model that answers a chunk wins for that chunk.
const MODELS = (process.env.I18N_MODEL || "gemini/gemini-3.5-flash-lite,gemini/gemini-3.1-flash-lite-preview")
  .split(",")
  .map((m) => m.trim())
  .filter(Boolean);
const CHUNK = Number(process.env.I18N_CHUNK || 40);
const CONCURRENCY = Math.max(1, Number(process.env.I18N_CONCURRENCY || 3));
const TIMEOUT_MS = Number(process.env.I18N_TIMEOUT_MS || 180000);
const MAX_ATTEMPTS = Math.max(1, Number(process.env.I18N_ATTEMPTS || 4));
// Chunks with at most this many missing entries get a per-key retry pass.
const SALVAGE_MAX = Number(process.env.I18N_SALVAGE_MAX || 15);

const LOCALE_LANGUAGE = {
  vi: "Vietnamese",
  "zh-CN": "Simplified Chinese (Mainland)",
  "zh-TW": "Traditional Chinese (Taiwan)",
  ja: "Japanese",
  ko: "Korean",
  th: "Thai",
  id: "Indonesian",
  km: "Khmer",
  fa: "Persian (Farsi)",
  "pt-BR": "Brazilian Portuguese",
  ar: "Arabic",
  he: "Hebrew",
  ur: "Urdu",
  hi: "Hindi",
  bn: "Bengali",
  ru: "Russian",
  uk: "Ukrainian",
  de: "German",
  fr: "French",
  es: "Spanish",
  it: "Italian",
  nl: "Dutch",
  pl: "Polish",
  cs: "Czech",
  tr: "Turkish",
  ro: "Romanian",
  sv: "Swedish",
  el: "Greek",
  hu: "Hungarian",
  fi: "Finnish",
  da: "Danish",
  no: "Norwegian",
  tl: "Tagalog",
  "pt-PT": "European Portuguese",
};

const args = process.argv.slice(2);
const dryRun = args.includes("--dry-run");
const limitArg = args.indexOf("--limit");
const limit = limitArg !== -1 ? Number(args[limitArg + 1]) : Infinity;
const locales = args.filter((a, i) => !a.startsWith("--") && args[i - 1] !== "--limit");

if (!locales.length) {
  console.error("Usage: node scripts/i18n/translate.mjs <locale> [locale...] [--dry-run] [--limit N]");
  process.exit(2);
}

// Only localizable strings are worth translating; identifiers and model ids are
// excluded so the job spends no tokens on strings that must stay English.
const { localizable: canonical } = extractStrings({ repoRoot, dirs: DEFAULT_DIRS });

/** Reads a dictionary; returns {} if absent/unreadable (fail-open). */
function readDict(locale) {
  const file = join(LITERALS, `${locale}.json`);
  if (!existsSync(file)) return {};
  try {
    return JSON.parse(readFileSync(file, "utf8"));
  } catch (e) {
    console.error(`! ${locale}.json unreadable: ${e.message}`);
    return {};
  }
}

function writeDict(locale, dict) {
  const sorted = {};
  for (const key of Object.keys(dict).sort()) sorted[key] = dict[key];
  writeFileSync(join(LITERALS, `${locale}.json`), `${JSON.stringify(sorted, null, 2)}\n`, "utf8");
}

/** Keys that still need a value: absent, empty, or byte-identical to English. */
function pendingKeys(dict) {
  return canonical.filter((k) => {
    if (FIXED_LABELS.has(k)) return false;
    const v = dict[k];
    return typeof v !== "string" || v.trim() === "" || v === k;
  });
}

const PLACEHOLDER_RE = /\{([a-zA-Z_][\w]*)(\s*,[^}]*)?\}/g;

function placeholdersOf(text) {
  const names = new Set();
  let m;
  PLACEHOLDER_RE.lastIndex = 0;
  while ((m = PLACEHOLDER_RE.exec(text)) !== null) names.add(m[1]);
  return names;
}

function samePlaceholders(source, translated) {
  const a = placeholdersOf(source);
  const b = placeholdersOf(translated);
  if (a.size !== b.size) return false;
  for (const name of a) if (!b.has(name)) return false;
  return true;
}

/**
 * Prompt for a whole chunk.
 *
 * `strict` exists because the cheap models happily echo the English back when a
 * string "looks like" a product name, which makes the job report `added=N` while
 * the audit still sees every key as untranslated. In strict mode copying the
 * source is explicitly an error.
 */
function buildPrompt(language, keys, strict = false) {
  const numbered = keys.map((k, i) => `${i + 1}. ${k}`).join("\n");
  const echoRule = strict
    ? `- Returning the English text unchanged is a FAILURE. Every entry must be written in ${language} script. Only per-word technical tokens (MCP, API, URL, JSON, OAuth, CLI, SDK, ID, HTTP) and product names (9Router, Jev Router) may stay in Latin script; the surrounding words must still be translated.`
    : `- Emit one entry for every number listed. Never skip an entry.`;
  return `You are a UI localizer for a developer dashboard (an OpenAI-compatible LLM router: providers, usage stats, combos, MCP hub, skills).

Translate each numbered UI string into ${language}.

Rules:
- Output ONLY a JSON object whose keys are the string NUMBERS and whose values are the translations, e.g. {"1":"...","2":"..."}.
${echoRule}
- Keep every {placeholder} token exactly as-is, including {count, plural, ...} blocks.
- Keep product names, model names, provider names, HTTP terms, file paths, keyboard shortcuts and code identifiers untranslated (9Router, Codex, MCP, MCP Hub, Jev Router, API, URL, JSON, OAuth, CLI, SDK, IDE, Tailwind, React, Next.js).
- "Skills Hub", "Claude Code", "Cursor / pi", "Hermes", "Playwright MCP", "Exa Web Search", "Redis", "Cache-Control: no-cache", "Vision", "Ultra" are fixed product/technical labels: keep them exactly as written.
- Keep leading/trailing punctuation and capitalization style natural for the target language.
- Keep it short - these are buttons, labels, table headers, tooltips.
- No prose, no markdown fences.

Strings:
${numbered}`;
}

/**
 * Fixed labels that are the same token in every locale. Translating them would
 * make them unrecognizable (they name a vendor product, an HTTP header or a
 * mode the user also sees in docs/URLs). Mirrored in extract.mjs so the audit
 * stops counting them as untranslated work.
 */
export const FIXED_LABELS = new Set([
  "Skills Hub",
  "Claude Code",
  "Cursor / pi",
  "Hermes",
  "Playwright MCP",
  "Exa Web Search",
  "Redis",
  "Cache-Control: no-cache",
  "Vision",
  "Ultra",
]);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function callProxy(prompt, model) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const res = await fetch(`${PROXY_URL}/v1/chat/completions`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        // Never let the proxy's semantic response cache answer a translation
        // request: prompt bodies differ only by the target language, so a
        // sister-locale entry gets returned (this corrupted whole dictionaries
        // for ar/ru/etc. — see specs/010-i18n-full-implementation/research.md).
        "cache-control": "no-cache",
        "x-9router-cache-bypass": "1",
      },
      body: JSON.stringify({
        model,
        temperature: 0,
        max_tokens: 8000,
        messages: [{ role: "user", content: prompt }],
      }),
      signal: controller.signal,
    });
    if (!res.ok) {
      const body = await res.text();
      const err = new Error(`HTTP ${res.status}: ${body.slice(0, 160)}`);
      err.retryable = res.status === 429 || res.status === 503 || res.status >= 500;
      throw err;
    }
    const data = await res.json();
    const content = data?.choices?.[0]?.message?.content ?? "";
    if (!content.trim()) {
      const err = new Error("empty completion");
      err.retryable = true;
      throw err;
    }
    return content;
  } finally {
    clearTimeout(timer);
  }
}

/** Ask one chunk with retries, rotating models on retryable failures. */
async function callWithRetry(prompt) {
  let lastError;
  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt += 1) {
    const model = MODELS[attempt % MODELS.length];
    try {
      return await callProxy(prompt, model);
    } catch (err) {
      lastError = err;
      if (!err.retryable && attempt > 0) break;
      // 429s come with a reset hint of ~18-60s; back off and try again.
      await sleep(Math.min(60000, 3000 * 2 ** attempt));
    }
  }
  throw lastError;
}

function parseJsonObject(raw) {
  if (!raw) return null;
  let text = raw.trim();
  const fence = text.match(/```(?:json)?\s*([\s\S]*?)```/);
  if (fence) text = fence[1].trim();
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start === -1 || end === -1 || end <= start) return null;
  try {
    const parsed = JSON.parse(text.slice(start, end + 1));
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

const stats = { added: 0, rejected: 0, failedChunks: 0 };

/** Keys that still need a value: absent, empty, or byte-identical to English. */
function needsValue(dict, key) {
  const v = dict[key];
  return typeof v !== "string" || v.trim() === "" || v === key;
}

/**
 * Translates one chunk, mapping responses back by list index so a model that
 * reorders, re-words or drops a key can never corrupt another entry.
 */
async function translateChunk(language, keys, strict = false) {
  const raw = await callWithRetry(buildPrompt(language, keys, strict));
  const parsed = parseJsonObject(raw);
  if (!parsed) {
    stats.failedChunks += 1;
    console.warn(`  ! unparsable response for chunk of ${keys.length}`);
    return {};
  }
  const accepted = {};
  for (let i = 0; i < keys.length; i += 1) {
    const key = keys[i];
    const value = parsed[String(i + 1)] ?? parsed[key];
    if (typeof value !== "string" || !value.trim()) {
      stats.rejected += 1;
      continue;
    }
    if (!samePlaceholders(key, value)) {
      stats.rejected += 1;
      continue;
    }
    // Echoing the English back is not a translation; let the salvage pass retry
    // it with the strict prompt instead of writing a no-op entry.
    if (value.trim() === key && !FIXED_LABELS.has(key)) {
      stats.rejected += 1;
      continue;
    }
    accepted[key] = value.trim();
  }
  return accepted;
}

/** Last resort: one request per key, with the strict prompt. */
async function translateOne(language, key) {
  try {
    const accepted = await translateChunk(language, [key], true);
    return accepted[key] ?? null;
  } catch {
    return null;
  }
}

function chunk(list, size) {
  const out = [];
  for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size));
  return out;
}

async function processLocale(locale) {
  const language = LOCALE_LANGUAGE[locale];
  if (!language) {
    console.error(`! unknown locale ${locale} (add it to LOCALE_LANGUAGE)`);
    return;
  }
  const dict = readDict(locale);
  const pending = pendingKeys(dict).slice(0, limit);
  console.log(`\n[${locale}] ${language}: ${pending.length} of ${canonical.length} keys pending`);
  if (!pending.length) return;

  const chunks = chunk(pending, CHUNK);
  if (dryRun) {
    console.log(`  would send ${chunks.length} chunk(s) of ~${CHUNK} keys`);
    console.log(`  first chunk:\n${pending.slice(0, Math.min(5, pending.length)).map((k) => `    - ${k}`).join("\n")}`);
    return;
  }

  let index = 0;
  const worker = async () => {
    while (index < chunks.length) {
      const myIndex = index;
      index += 1;
      const keys = chunks[myIndex];
      process.stdout.write(`  chunk ${myIndex + 1}/${chunks.length} (${keys.length} keys) ... `);
      try {
        let accepted = await translateChunk(language, keys);
        let count = Object.keys(accepted).length;
        let leftover = keys.filter((k) => !(k in accepted));
        if (leftover.length) {
          // One strict retry for the whole chunk before falling back to per-key
          // requests: echoing models usually fix every entry at once.
          const retry = await translateChunk(language, leftover, true);
          Object.assign(accepted, retry);
          count = Object.keys(accepted).length;
          leftover = keys.filter((k) => !(k in accepted));
        }
        if (leftover.length && leftover.length <= SALVAGE_MAX) {
          const salvaged = await Promise.all(leftover.map((k) => translateOne(language, k)));
          leftover.forEach((k, i) => {
            if (salvaged[i]) {
              accepted[k] = salvaged[i];
              count += 1;
            }
          });
        }
        for (const [k, v] of Object.entries(accepted)) {
          // Re-check right before writing: another worker may own an overlapping key.
          if (needsValue(dict, k)) dict[k] = v;
        }
        stats.added += count;
        writeDict(locale, dict);
        console.log(`+${count}`);
      } catch (err) {
        stats.failedChunks += 1;
        console.log(`failed (${err.message})`);
      }
    }
  };

  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, chunks.length) }, worker));
  console.log(`[${locale}] done: +${stats.added} keys written`);
}

for (const locale of locales) {
  await processLocale(locale);
}

console.log(
  `\nsummary: added=${stats.added} rejected=${stats.rejected} failedChunks=${stats.failedChunks}`,
);
if (stats.failedChunks) {
  console.log("Re-run the same command to retry the missing keys (the job is idempotent).");
}
