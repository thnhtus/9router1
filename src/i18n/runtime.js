"use client";

import {
  DEFAULT_LOCALE,
  LOCALE_COOKIE,
  getLocaleDirection,
  normalizeLocale,
} from "./config";
import { setFormatLocale } from "./format";

let translationMap = {};
let currentLocale = DEFAULT_LOCALE;
let reloadCallbacks = [];
let observer = null;

// HTML attributes whose values are user-visible text and therefore translatable.
export const TRANSLATABLE_ATTRIBUTES = [
  "placeholder",
  "title",
  "aria-label",
  "alt",
  "aria-placeholder",
  "aria-description",
];

// Read locale from cookie
function getLocaleFromCookie() {
  if (typeof document === "undefined") return DEFAULT_LOCALE;
  const cookie = document.cookie
    .split(";")
    .find((c) => c.trim().startsWith(`${LOCALE_COOKIE}=`));
  const value = cookie ? decodeURIComponent(cookie.split("=")[1]) : DEFAULT_LOCALE;
  return normalizeLocale(value);
}

// Load translation map
async function loadTranslations(locale) {
  if (locale === "en") {
    translationMap = {};
    return;
  }

  try {
    const response = await fetch(`/i18n/literals/${locale}.json`, { cache: "no-cache" });
    translationMap = await response.json();
  } catch (err) {
    console.warn("[i18n] Failed to load translations for", locale, err);
    translationMap = {};
  }
}

/* ---------------------------------------------------------------------------
 * Interpolation
 *
 * Supports a pragmatic subset of ICU MessageFormat so dynamic strings such as
 * "{count} requests (7d)" or "{provider} connected" can be translated:
 *   {name}                       -> params.name
 *   {count, number}              -> Intl-formatted number
 *   {count, plural, one {..} other {..}}
 *   {gender, select, male {..} other {..}}
 * Anything unparsable falls back to the original template untouched.
 * ------------------------------------------------------------------------- */

function lookupDeep(map, key) {
  if (!map || typeof map !== "object") return undefined;
  if (Object.prototype.hasOwnProperty.call(map, key)) return map[key];
  // Nested dictionaries (dot-notation keys) support.
  if (key.includes(".")) {
    let node = map;
    for (const part of key.split(".")) {
      if (!node || typeof node !== "object") return undefined;
      node = node[part];
    }
    if (typeof node === "string") return node;
  }
  return undefined;
}

function pluralCategory(locale, count) {
  try {
    return new Intl.PluralRules(normalizeLocale(locale)).select(Number(count));
  } catch {
    return Number(count) === 1 ? "one" : "other";
  }
}

function matchBracedBlock(text, openIndex) {
  // openIndex points at "{"; returns index of the matching "}".
  let depth = 0;
  for (let i = openIndex; i < text.length; i += 1) {
    if (text[i] === "{") depth += 1;
    else if (text[i] === "}") {
      depth -= 1;
      if (depth === 0) return i;
    }
  }
  return -1;
}

function splitTopLevel(text, separator = ",") {
  const parts = [];
  let depth = 0;
  let buf = "";
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (ch === "{") depth += 1;
    if (ch === "}") depth -= 1;
    if (ch === separator && depth === 0) {
      parts.push(buf);
      buf = "";
    } else {
      buf += ch;
    }
  }
  parts.push(buf);
  return parts;
}

/**
 * Parse `key {body} key {body} ...` branch lists (ICU plural/select arms).
 * Arms are whitespace-separated, NOT comma-separated — a naive comma split
 * leaves every arm after the first attached to it.
 * @returns {Record<string, string>}
 */
function parseBranches(text) {
  const branches = {};
  let i = 0;
  while (i < text.length) {
    const open = text.indexOf("{", i);
    if (open === -1) break;
    const key = text.slice(i, open).trim();
    const close = matchBracedBlock(text, open);
    if (close === -1) break;
    if (key) branches[key] = text.slice(open + 1, close);
    i = close + 1;
  }
  return branches;
}

function applyPlural(locale, inner, params) {
  // inner = "count, plural, one {..} other {..}"
  const parts = splitTopLevel(inner);
  const varName = parts[0].trim();
  const count = Number(params[varName] ?? 0);
  const category = pluralCategory(locale, count);
  // Everything after "<var>, plural," is the arm list.
  const armIndex = inner.indexOf(parts[1]);
  const armList = armIndex === -1 ? "" : inner.slice(armIndex + parts[1].length).replace(/^\s*,/, "");
  const branches = parseBranches(armList);
  const chosen = branches[category] ?? branches.other ?? branches.one ?? "";
  // ICU shorthand: inside a plural branch, `#` is the formatted count.
  const rendered = chosen.replace(/#/g, formatParam("number", count, locale));
  return interpolate(rendered, params, locale);
}

function applySelect(locale, inner, params) {
  const parts = splitTopLevel(inner);
  const varName = parts[0].trim();
  const value = String(params[varName] ?? "");
  const armIndex = inner.indexOf(parts[1]);
  const armList = armIndex === -1 ? "" : inner.slice(armIndex + parts[1].length).replace(/^\s*,/, "");
  const branches = parseBranches(armList);
  return interpolate(branches[value] ?? branches.other ?? "", params, locale);
}

function formatParam(type, value, locale) {
  if (type === "number") {
    const num = Number(value);
    if (!Number.isFinite(num)) return String(value);
    try {
      return new Intl.NumberFormat(normalizeLocale(locale)).format(num);
    } catch {
      return String(value);
    }
  }
  if (type === "date") {
    try {
      return new Intl.DateTimeFormat(normalizeLocale(locale)).format(new Date(value));
    } catch {
      return String(value);
    }
  }
  return String(value);
}

export function interpolate(template, params = {}, locale = currentLocale) {
  if (typeof template !== "string") return template;
  if (!template.includes("{")) return template;

  let out = "";
  let i = 0;
  while (i < template.length) {
    const open = template.indexOf("{", i);
    if (open === -1) {
      out += template.slice(i);
      break;
    }
    out += template.slice(i, open);
    const close = matchBracedBlock(template, open);
    if (close === -1) {
      out += template.slice(open);
      break;
    }
    const inner = template.slice(open + 1, close);
    const parts = splitTopLevel(inner);
    const varName = (parts[0] || "").trim();
    const type = (parts[1] || "").trim();

    try {
      if (type === "plural") {
        out += applyPlural(locale, inner, params);
      } else if (type === "select") {
        out += applySelect(locale, inner, params);
      } else if (type === "number" || type === "date") {
        out += formatParam(type, params[varName], locale);
      } else {
        const value = params[varName];
        out += value === undefined || value === null ? `{${varName}}` : String(value);
      }
    } catch {
      out += template.slice(open, close + 1);
    }
    i = close + 1;
  }
  return out;
}

// Detect whether a string looks like an already-interpolated runtime value
// (e.g. "42 requests") that could match a "{count} requests" dictionary entry.
const INTERPOLATION_READY = /^[^<>{}]*$/;
const PLACEHOLDER_PATTERNS = [];
let TEMPLATE_KEYS = [];
// Memo for `matchInterpolated` — DOM walkers hit the same literals repeatedly.
const INTERPOLATION_MEMO = new Map();
const INTERPOLATION_MEMO_LIMIT = 5000;

function buildPatterns() {
  PLACEHOLDER_PATTERNS.length = 0;
  INTERPOLATION_MEMO.clear();
  TEMPLATE_KEYS = Object.keys(translationMap).filter((k) => k.includes("{"));
  for (const key of TEMPLATE_KEYS) {
    if (!key.includes("{")) continue;
    // Skip ICU constructs (plural/select) — those are resolved through
    // imperative `t()` calls, not DOM text matching.
    if (/\{[^}]*,(plural|select)\b/.test(key)) continue;
    const names = [];
    let pattern = "^";
    let last = 0;
    const re = /\{([a-zA-Z_][\w]*)\}/g;
    let m;
    while ((m = re.exec(key)) !== null) {
      pattern += key.slice(last, m.index).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      pattern += "(.+?)";
      names.push(m[1]);
      last = m.index + m[0].length;
    }
    pattern += key.slice(last).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    pattern += "$";
    try {
      PLACEHOLDER_PATTERNS.push({ key, names, regex: new RegExp(pattern, "u") });
    } catch {
      /* skip malformed key */
    }
  }
}

function matchInterpolated(text) {
  if (!text || !INTERPOLATION_READY.test(text)) return null;
  const memoized = INTERPOLATION_MEMO.get(text);
  if (memoized !== undefined) return memoized;
  const result = matchInterpolatedUncached(text);
  if (INTERPOLATION_MEMO.size >= INTERPOLATION_MEMO_LIMIT) INTERPOLATION_MEMO.clear();
  INTERPOLATION_MEMO.set(text, result);
  return result;
}

function matchInterpolatedUncached(text) {
  for (const entry of PLACEHOLDER_PATTERNS) {
    const m = entry.regex.exec(text);
    if (!m) continue;
    const params = {};
    entry.names.forEach((name, idx) => {
      params[name] = m[idx + 1];
    });
    return { key: entry.key, params };
  }
  return null;
}

/**
 * Translate a string.
 *  - Exact dictionary hit -> translation.
 *  - Template hit with runtime values -> interpolate the dictionary template.
 *  - Optional `params` lets callers pass values for ICU/plural translation.
 */
/** Split the leading/trailing whitespace off so a lookup can use the core text. */
function splitEdgeWhitespace(text) {
  const lead = text.match(/^\s*/)[0];
  const tail = text.match(/\s*$/)[0];
  return { lead, tail, core: text.slice(lead.length, text.length - tail.length) };
}

export function translate(text, params) {
  if (!text || typeof text !== "string") return text;
  const { lead, tail, core } = splitEdgeWhitespace(text);
  if (!core) return text;
  if (currentLocale === "en") {
    // Still apply caller-supplied interpolation so en templates work.
    return params ? interpolate(text, params, currentLocale) : text;
  }

  const direct = lookupDeep(translationMap, core);
  if (typeof direct === "string" && direct.length > 0) {
    const value = params ? interpolate(direct, params, currentLocale) : direct;
    // Inline JSX splits a sentence across elements; dropping the surrounding
    // whitespace would glue words together on the rendered page.
    return `${lead}${value}${tail}`;
  }
  const trimmed = core;

  // Template with placeholders and explicit params.
  if (params) {
    for (const key of TEMPLATE_KEYS) {
      if (!key.includes("{")) continue;
      try {
        const rendered = interpolate(key, params, currentLocale);
        if (rendered === trimmed) {
          const target = translationMap[key];
          if (typeof target === "string" && target.length > 0) {
            return interpolate(target, params, currentLocale);
          }
        }
      } catch {
        /* ignore */
      }
    }
  }

  // Runtime text that matches a "{var} literal" template.
  const match = matchInterpolated(trimmed);
  if (match) {
    const target = translationMap[match.key];
    if (typeof target === "string" && target.length > 0) {
      return interpolate(target, match.params, currentLocale);
    }
  }

  return text;
}

// Imperative translation for JS values (toasts, alerts, titles computed in code).
export function t(text, params) {
  return translate(text, params);
}

// Get current locale - exported for use in components
export function getCurrentLocale() {
  return currentLocale;
}

// Register callback for locale changes
export function onLocaleChange(callback) {
  reloadCallbacks.push(callback);
  return () => {
    reloadCallbacks = reloadCallbacks.filter((cb) => cb !== callback);
  };
}

function hasSkipAncestor(element) {
  let node = element;
  while (node) {
    if (node.hasAttribute && node.hasAttribute("data-i18n-skip")) return true;
    node = node.parentElement;
  }
  return false;
}

// Elements whose text content must not be touched.
const SKIP_TAGS = new Set([
  "script",
  "style",
  "code",
  "pre",
  "colgroup",
  "table",
  "thead",
  "tbody",
  "tfoot",
  "tr",
  "select",
  "datalist",
  "optgroup",
  "textarea",
]);

// Process text node
function processTextNode(node) {
  const current = node.nodeValue;
  if (!current || !current.trim()) return;

  // Skip if parent is script, style, code, or structural elements
  const parent = node.parentElement;
  if (!parent) return;
  if (hasSkipAncestor(parent)) return;
  if (SKIP_TAGS.has(parent.tagName?.toLowerCase())) return;

  // React reuses text nodes and rewrites their value on re-render (a
  // characterData mutation, no childList event). When the current value is
  // neither our last translation nor the recorded original, it is fresh
  // source text — re-capture it as the new original before translating.
  const isOurTranslation = node._translated != null && current === node._translated;
  const isSameAsOriginal = current === node._originalText;
  if (!isOurTranslation && !isSameAsOriginal) {
    node._originalText = current;
  }
  if (node._originalText == null) node._originalText = current;

  // Translate from the recorded original so locale switches stay idempotent
  const translated = translate(node._originalText);
  node._translated = translated;

  // Only update if different to avoid unnecessary DOM mutations
  if (translated !== node.nodeValue) {
    node.nodeValue = translated;
  }
}

// Process translatable attributes on a single element.
function processElementAttributes(element) {
  if (!element || element.nodeType !== Node.ELEMENT_NODE) return;
  // `data-i18n-skip` on an ancestor must protect the whole subtree, not only
  // the element that carries it (a dialog wrapper sets it once).
  if (hasSkipAncestor(element)) return;

  for (const attr of TRANSLATABLE_ATTRIBUTES) {
    const current = element.getAttribute(attr);
    if (!current || !current.trim()) continue;

    const store = element._i18nAttrs || (element._i18nAttrs = {});
    const prev = store[attr];
    const isOurTranslation = prev && prev.translated === current;
    const isSameAsOriginal = prev && prev.original === current;
    if (!isOurTranslation && !isSameAsOriginal) {
      store[attr] = { original: current, translated: current };
    }
    const original = store[attr].original;
    const translated = translate(original);
    store[attr].translated = translated;
    if (translated !== current) {
      element.setAttribute(attr, translated);
    }
  }
}

// Apply the dictionary to one element's translatable attributes.
// Exported so the contract is testable without a full DOM implementation.
export function applyAttributeTranslations(element) {
  processElementAttributes(element);
}

// Process all text nodes and translatable attributes inside an element.
function processElement(element) {
  if (!element) return;

  const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT, null, false);

  let node;
  const nodesToProcess = [];

  // Collect all nodes first to avoid live collection issues
  while ((node = walker.nextNode())) {
    nodesToProcess.push(node);
  }

  nodesToProcess.forEach(processTextNode);

  // Attributes: the root plus every descendant that carries one of the
  // translatable attributes.
  if (element.nodeType === Node.ELEMENT_NODE) {
    processElementAttributes(element);
    const descendants = element.querySelectorAll(
      TRANSLATABLE_ATTRIBUTES.map((a) => `[${a}]`).join(","),
    );
    descendants.forEach(processElementAttributes);
  }
}

// Apply <html lang> and <html dir> for the active locale.
export function applyDocumentLocale(locale = currentLocale) {
  if (typeof document === "undefined") return;
  const normalized = normalizeLocale(locale);
  const root = document.documentElement;
  if (!root) return;
  root.setAttribute("lang", normalized);
  root.setAttribute("dir", getLocaleDirection(normalized));
}

function reconnectObserver() {
  if (typeof MutationObserver === "undefined" || typeof document === "undefined") return;
  if (observer) {
    observer.disconnect();
    observer = null;
  }
  observer = new MutationObserver((mutations) => {
    mutations.forEach((mutation) => {
      if (mutation.type === "characterData") {
        processTextNode(mutation.target);
        return;
      }
      if (mutation.type === "attributes") {
        if (mutation.target?.nodeType === Node.ELEMENT_NODE) {
          processElementAttributes(mutation.target);
        }
        return;
      }
      mutation.addedNodes.forEach((node) => {
        if (node.nodeType === Node.ELEMENT_NODE) {
          processElement(node);
        } else if (node.nodeType === Node.TEXT_NODE) {
          processTextNode(node);
        }
      });
    });
  });

  observer.observe(document.body, {
    childList: true,
    subtree: true,
    characterData: true,
    attributes: true,
    attributeFilter: TRANSLATABLE_ATTRIBUTES,
  });
}

// Initialize runtime i18n
export async function initRuntimeI18n() {
  if (typeof window === "undefined") return;

  currentLocale = getLocaleFromCookie();
  setFormatLocale(currentLocale);
  await loadTranslations(currentLocale);
  buildPatterns();
  applyDocumentLocale(currentLocale);

  // Process existing DOM
  processElement(document.body);

  // Watch for new nodes, in-place text rewrites (React reuses text nodes →
  // characterData with no childList event), and attribute changes.
  reconnectObserver();
}

// Reload translations when locale changes
export async function reloadTranslations() {
  currentLocale = getLocaleFromCookie();
  setFormatLocale(currentLocale);
  await loadTranslations(currentLocale);
  buildPatterns();
  applyDocumentLocale(currentLocale);

  // Notify all registered callbacks
  reloadCallbacks.forEach((callback) => {
    try {
      callback(currentLocale);
    } catch (err) {
      console.warn("[i18n] locale-change callback failed", err);
    }
  });

  // Re-process entire DOM (will use stored original text)
  processElement(document.body);
}

// Test-only hook so unit tests can inject a dictionary without a network fetch.
export function __setTranslationMapForTests(map, locale = "vi") {
  translationMap = map || {};
  currentLocale = normalizeLocale(locale);
  setFormatLocale(currentLocale);
  buildPatterns();
}
