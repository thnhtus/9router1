#!/usr/bin/env node
/**
 * i18n source string extractor.
 *
 * The dashboard translates at runtime by matching the *rendered English text*
 * against a flat dictionary (`public/i18n/literals/<locale>.json`). That means
 * the canonical key set is not something we can read from a source-of-truth
 * file — it has to be derived from the JSX itself.
 *
 * This module parses the dashboard/shared components and returns:
 *   - every JSX text node that contains letters
 *   - every user-visible attribute value (placeholder, title, aria-label, alt,
 *     aria-placeholder, aria-description)
 *
 * Deterministic and dependency-free so both the audit script and the
 * translation script operate on exactly the same key set.
 */

import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";

export const TRANSLATABLE_ATTRIBUTES = [
  "placeholder",
  "title",
  "aria-label",
  "alt",
  "aria-placeholder",
  "aria-description",
];

const SKIP_DIRS = new Set(["node_modules", ".next", ".git", "dist", "build", "coverage"]);

const TEXT_RE = />([^<>{}]{2,200})</g;
const ATTR_RE = new RegExp(
  // Handles both "..." and {'...'} attribute values.
  `\\b(${TRANSLATABLE_ATTRIBUTES.join("|")})\\s*=\\s*(?:"([^"]{2,200})"|\\{\\s*"([^"]{2,200})"\\s*\\}|\\{\\s*'([^']{2,200})'\\s*\\})`,
  "g",
);
const T_CALL_RE = /\bt\(\s*(?:"([^"]{2,200})"|'([^']{2,200})')/g;

// JSX expressions in object form: `{ href: "/x", label: "Endpoint & Key" }`.
// The dashboard builds sidebars, menu items, cards and option lists as arrays of
// objects, so a large share of UI copy never appears as a JSX text node.
const UI_PROP_NAMES =
  "label|title|subtitle|description|desc|text|message|tooltip|heading|hint|ariaLabel|emptyText|placeholder";
const PROP_STRING_RE = new RegExp(
  `\\b(?:${UI_PROP_NAMES})\\s*:\\s*(?:"([^"\\\\]{3,200})"|'([^'\\\\]{3,200})')`,
  "g",
);

// JSX expression children: `{cond ? "A" : "B"}` and `{ok && "C"}`.
// These strings are rendered to the DOM just like plain text children, but the
// text-node regex above cannot see them because they sit inside braces.
const JSX_EXPR_RE = />\s*\{([^{}]{0,800})\}\s*</g;
const EXPR_STRING_RE = /"([^"\\]{3,240})"|'([^'\\]{3,240})'/g;

// Tailwind class names and icon-font fragments leak out of expressions that
// build className strings; they are never UI copy.
const CLASS_FRAGMENT_RE =
  /^(?:text-|bg-|flex|grid|space-|gap-|mt-|mb-|p[trblxy]?-|w-|h-|size-|rounded|border|shadow|hidden|block|inline|material-|absolute|relative|fixed|sticky|z-|inset|overflow|cursor|animate-|transition|duration-|ease-|opacity-|blur|saturate|hue-|grayscale|font-|leading-|tracking-|items-|justify-|self-|col-|row-|min-|max-|sm:|md:|lg:|xl:|2xl:)/;

/** String literals inside a JSX expression that render as text. */
export function extractExpressionLiterals(expression) {
  const out = [];
  if (!expression || !/[?:&]/.test(expression)) return out;
  EXPR_STRING_RE.lastIndex = 0;
  let m;
  while ((m = EXPR_STRING_RE.exec(expression)) !== null) {
    const value = (m[1] ?? m[2] ?? "").trim();
    if (!isTranslatableText(value)) continue;
    // Single short tokens are ids/keys/enums, not sentences.
    if (!/\s/.test(value) && !/[.?!:]$/.test(value)) continue;
    if (CLASS_FRAGMENT_RE.test(value)) continue;
    if (/^[A-Z][A-Za-z0-9]*$/.test(value)) continue; // enum-ish constant
    out.push(value);
  }
  return out;
}

function walk(dir, out = []) {
  let entries;
  try {
    entries = readdirSync(dir);
  } catch {
    return out;
  }
  for (const entry of entries) {
    if (SKIP_DIRS.has(entry)) continue;
    const full = join(dir, entry);
    let st;
    try {
      st = statSync(full);
    } catch {
      continue;
    }
    if (st.isDirectory()) walk(full, out);
    else if (/\.(js|jsx|ts|tsx)$/.test(entry)) out.push(full);
  }
  return out;
}

/** True when the string is code, a URL, an identifier, or otherwise not prose. */
export function isTranslatableText(raw) {
  const s = raw.trim();
  if (!s) return false;
  if (s.length > 160) return false;
  if (s.includes("\n") || s.includes("\t")) return false;
  if (!/[A-Za-z]{2}/.test(s)) return false;
  if (/^(https?:|\/\/|\/|\.{1,2}\/)/.test(s)) return false;
  // Escaped newlines / tabs / quotes leaked from JS string literals.
  if (/\\n|\\t|\\r|\\u[0-9a-fA-F]{4}/.test(s)) return false;
  // HTML entities used as arrow/icon glyphs, not words.
  if (/^(&[a-z]+;|[^A-Za-z]*)$/i.test(s)) return false;
  if (/&(gt|lt|amp|quot|#\d+);/.test(s) && !/[A-Za-z]{3,}\s+[A-Za-z]{2,}/.test(s)) return false;
  // Data-shaped: file paths, env var assignments, headers, globs, CRON snippets.
  if (s.includes("://") || /\{\s*\$\{/.test(s) || s.includes("${")) return false;
  if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(s) || /:\s*\S+;/.test(s)) return false;
  if (/\*\*\/|\*\*\*/.test(s)) return false;
  // Code-ish fragments that routinely leak out of JSX ternaries.
  if (/(=>|&&|\|\||===|!==|className=|useState|<\/|\/>|```|##)/.test(s)) return false;
  // Ternary / optional-chaining / comparison fragments captured between JSX
  // tags, e.g. ") : !headroomLocalUrl ? (".
  if (/\s\?\s|\)\s*:\s|\)\s*\?\s*\(|\?\.|\?\?|:\s*\(\s*$/.test(s)) return false;
  if (/\b(return|const|let|var|function|await|async|typeof|instanceof)\b/.test(s)) return false;
  if (/\.\w+\(/.test(s)) return false;
  // Entries that begin with a closing/clause marker are code fragments, not UI copy.
  if (/^[)\]}:,;]/.test(s)) return false;
  // A bare call expression, e.g. setOpen(true) — not UI copy.
  if (/^[A-Za-z_$][\w$.]*\([^()]*\)\s*[;,]?$/.test(s)) return false;
  // Strings made of nothing but interpolation placeholders, e.g. {{baseUrl}}.
  if (!/[A-Za-z]{2}/.test(s.replace(/\{\{?[^{}]*\}?\}/g, "").trim())) return false;
  // CSS class lists / snake_case ids / file names.
  if (/^[a-z0-9\-\s]+$/.test(s) && s.length > 24) return false;
  if (/^[A-Za-z0-9_.\-/]+\.(js|jsx|ts|tsx|json|md|css|mjs)$/.test(s)) return false;
  // Single tokens that are clearly identifiers rather than words: snake_case,
  // dotted paths, or a lone path segment with an extension-ish tail.
  if (/\b[A-Za-z0-9]+_[A-Za-z0-9_]+\b/.test(s)) return false;
  // Balanced braces only (interpolation placeholders).
  const opens = (s.match(/\{/g) || []).length;
  const closes = (s.match(/\}/g) || []).length;
  if (opens !== closes || opens > 2) return false;
  return true;
}

/**
 * Bare shell binaries / runners that only ever appear inside a command line.
 * A string whose first word is one of these is a command, not UI copy.
 */
const COMMAND_HEADS = new Set([
  "npx",
  "npm",
  "pnpm",
  "yarn",
  "bun",
  "node",
  "curl",
  "docker",
  "git",
  "pip",
  "uvx",
  "uv",
  "python3",
  "brew",
  "winget",
]);

/**
 * Product / vendor labels that are the same token in every locale: a translated
 * "Skills Hub" or "Redis" would be unrecognizable, and the same words appear in
 * docs, URLs and vendor consoles. Kept in sync with FIXED_LABELS in
 * scripts/i18n/translate.mjs so the audit and the filler agree on what is left
 * to do.
 */
const FIXED_LABELS = new Set([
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

/**
 * Vendor, product and protocol names that are never translated — they are the
 * same token in every locale. Matched case-sensitively against whole words so
 * ordinary prose that happens to contain "Cloud" stays localizable.
 */
const BRAND_TOKENS = new Set([
  "AWS",
  "IAM",
  "SSO",
  "SAML",
  "OAuth",
  "OpenID",
  "IdP",
  "SP",
  "ACS",
  "IDC",
  "Cloudflare",
  "Workers",
  "Vercel",
  "Netlify",
  "Deno",
  "Tailscale",
  "Tunnel",
  "Funnel",
  "Relay",
  "GitHub",
  "GitLab",
  "Twitter",
  "Voyage",
  "Exa",
  "Claude",
  "Cursor",
  "Gemini",
  "OpenAI",
  "Anthropic",
  "Keycloak",
  "Authentik",
  "Okta",
  "Auth0",
  "Entra",
  "Azure",
  "AD",
  "JSON",
  "Base64",
  "MCP",
  "API",
  "CLI",
  "SDK",
  "IDE",
  "Jev",
  "Pi",
  "Funnel",
  "NVIDIA",
  "Google",
  "Microsoft",
]);

/**
 * Multi-word product names that are trademarks, not prose: translated they
 * would be unrecognizable to the user looking for them in a vendor console.
 */
const BRAND_PHRASES = new Set([
  "aws iam identity center",
  "aws builder id",
  "cloudflare workers ai",
  "microsoft entra id",
  "identity center",
  "single sign-on",
  "assertion consumer service",
  "personal access token",
  "personal access tokens",
  "openid profile email",
  "combo round robin",
  "client secret",
  "sp entity id",
  "gateway endpoint",
  "frontend stack",
  "frontend, react",
]);

/**
 * Technical nouns that carry no translatable prose. Single-word entries only:
 * a two-word string mixing one of these with real prose is still localizable.
 */
const TECH_TERMS = new Set([
  "api",
  "hub",
  "lan",
  "regex",
  "stdio",
  "terminal",
  "bearer",
  "client",
  "slug",
  "runtime",
  "harness",
  "menu",
  "model",
  "models",
  "email",
  "proxy",
  "combo",
  "router",
  "prompt",
  "tunnel",
  "cookie",
  "wifi",
  "prompt",
  "frontend",
  "bolt",
  "gavel",
  "radar",
  "tok",
  "voyage",
  "claude",
  "codex",
  "droid",
  "opencode",
  "npx",
  "stdio",
  "access",
  "token",
  "tokens",
  "scope",
  "scopes",
  "base",
  "url",
  "auth",
  "raw",
  "choice",
  "entity",
  "audience",
  "web",
  "fetch",
  "cache-control",
  "json",
  "9router",
  "relay",
  "cwd",
  "windows",
  "macos",
  "linux",
]);

/** Letters with diacritics that only appear in already-localized source text. */
const NON_ASCII_LETTER = /[^\x00-\x7F]/;

/** Lowercase kebab / snake / path-like example values (placeholder hints). */
function isExampleValue(core) {
  if (/^[a-z0-9]+(-[a-z0-9]+)+$/.test(core)) return true; // my-combo, deno-relay
  if (/^[a-z0-9]+(_[a-z0-9]+)+$/.test(core)) return true; // my_combo
  if (/^[a-z0-9]+(\.[a-z0-9]+)+$/.test(core)) return true; // a.b.c
  if (/^[a-z][a-z0-9]*$/.test(core) && core.length > 12) return true; // long lowercase token
  return false;
}

/**
 * True when the whole string is a runtime identifier or example value rather
 * than prose: kebab/snake/dotted ids, slash-joined paths, `→ token` arrows, and
 * labels that end in a colon without any verb.
 */
function isIdentifierLike(s) {
  // Strip surrounding arrows, a leading "+" sign, a leading "N." list marker,
  // and trailing colons so "Jev Router →", "+ Combo", "2. 9Router Hub" all
  // collapse to the token core they really are.
  let core = s.replace(/^[\u2192\u2190+>\s]+/, "").replace(/[\u2192\u2190<]+\s*$/, "").replace(/[:：]+$/, "").trim();
  core = core.replace(/^\d+\s*\.\s*/, "");
  if (!core) return true;
  if (FIXED_LABELS.has(core) || FIXED_LABELS.has(s.trim())) return true;
  if (isExampleValue(core)) return true;
  // Nothing below may accept a sentence: a string with a lowercase verb-ish word
  // is prose and must stay localizable.
  if (/\b[a-z]{2,}\b/.test(core.replace(/\b(and|or)\b/gi, "")) && !isTokenOnly(core.split(/\s+/))) {
    return false;
  }
  // Slash-joined lists, with or without spaces around the "/":
  // "macOS / Linux / Windows:", "SP Entity ID / Audience (samlIssuer)".
  if (/\//.test(core)) return true;
  // Comma-joined example values: "npx, uvx, node, python3".
  const parts = core.split(/\s*,\s*/);
  if (parts.length > 1 && parts.every((p) => !/\s/.test(p) && p.length < 16)) return true;
  return false;
}

/**
 * True when every word is a brand, an acronym, a technical noun or a bare
 * number — i.e. the string is a label made only of fixed tokens.
 */
function isTokenOnly(words) {
  if (BRAND_PHRASES.has(words.join(" ").toLowerCase())) return true;
  return words.every((w) => {
    const word = w.replace(/[^\p{L}\p{N}]+/gu, "");
    if (!word) return true; // punctuation / arrows are separators
    if (/[a-z][A-Z]/.test(word)) return true; // CamelCase product token: CLIProxyAPI
    if (/^[0-9.]+$/.test(word)) return true; // version / number
    if (/^[A-Z0-9]{2,8}$/.test(word)) return true; // acronym
    if (BRAND_TOKENS.has(word)) return true;
    if (TECH_TERMS.has(word.toLowerCase())) return true;
    if (isExampleValue(word)) return true;
    return false;
  });
}

/**
 * Strings that must stay byte-identical in every locale: product names, model
 * ids, acronyms, code identifiers and data shapes. They are extracted (the DOM
 * matcher still sees them) but excluded from coverage math, otherwise a locale
 * can never reach its threshold.
 */
export function isNonLocalizable(raw) {
  const s = String(raw || "").trim();
  if (!s) return true;
  if (!/[A-Za-z]/.test(s)) return true;
  // Flow-diagram node edges ("openai → target + URL + headers") are
  // node/edge identifiers, not user copy.
  if (s.includes("→") || s.includes("←")) return true;
  // CSS class utilities ("text-red-600 dark:text-amber-400").
  if (/\bdark:[a-z]/.test(s)) return true;
  if (
    /\b(?:text|bg|border|ring|from|to|via|fill|stroke|shadow|outline|divide|placeholder|accent|caret|decoration)-(?:slate|gray|zinc|neutral|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose)-(?:\d{2,3})\b/.test(
      s,
    )
  ) {
    return true;
  }
  // Letters outside ASCII usually mean the source string is already localized
  // copy (vi/th/ja text), not untranslated English. Strip typographic
  // punctuation, arrows and emoji first — those are decoration, not language.
  const lettersOnly = s
    .replace(/[\u2018-\u201F\u2013\u2014\u2026\u00b7\u2192\u2190\u00d7]/g, "")
    .replace(/[\u{1F000}-\u{1FAFF}\u{2600}-\u{27BF}\u{FE0F}\u{200D}]/gu, "");
  if (NON_ASCII_LETTER.test(lettersOnly)) return true;
  // URLs, paths, env assignments, header/config snippets.
  if (/^(https?:|[~/]|\.\.?\/)/.test(s)) return true;
  if (/^[A-Za-z_][A-Za-z0-9_]*\s*=/.test(s)) return true;
  if (/^[\w.-]+\/[\w.\-\/]+$/.test(s)) return true; // anthropic/claude-3-opus
  if (s.includes("...")) return true;
  if (/[|]/.test(s)) return true; // name|apiKey|accountId
  if (/\{\s*\$\{/.test(s) || s.includes("${")) return true;
  // Command lines: `npm install -g @openai/codex`, `npx 9router`, `curl -s ...`.
  const firstWord = s.split(/\s+/)[0].toLowerCase();
  if (COMMAND_HEADS.has(firstWord) && /\s/.test(s)) return true;
  if (/\s--?[a-z]/i.test(s)) return true; // carries a CLI flag
  if (isIdentifierLike(s)) return true; // kebab ids, path/platform lists, → tokens

  if (/\s/.test(s)) {
    // Multi-word: only a string made purely of fixed tokens is non-localizable.
    return isTokenOnly(s.split(/\s+/));
  }

  // Single tokens from here on.
  const core = s.replace(/[:：]+$/, "");
  if (/^[^A-Za-z]/.test(core)) return true; // !exclude, +Browse, (inactive) — flags, not words
  if (/^[A-Z0-9]{2,8}$/.test(core)) return true; // DNS, MCP, JSON, FREE
  if (BRAND_TOKENS.has(core)) return true; // AWS, Cloudflare, Tailscale
  if (TECH_TERMS.has(core.toLowerCase())) return true; // api, hub, model, terminal
  if (isExampleValue(core.toLowerCase())) return true; // my-combo, deno-relay
  if (/[a-z][A-Z]/.test(core)) return true; // camelCase / PascalCase with inner caps: GitHub, BaseURL, TypeScript
  if (/^[A-Z][a-z0-9]*[A-Z]/.test(core)) return true;
  if (/^(sk|pk|ghp|gho|ghs|xox[abp]|hf|glpat|AKIA|Bearer)[-_]/.test(core)) return true; // API keys / auth tokens
  if (core.includes("_")) return true; // mcpServers, ddo_
  if (/[0-9]/.test(core) && /[A-Za-z]/.test(core)) return true; // gpt-4, 9Router, macOS/Linux
  if (/[./\\]/.test(core)) return true; // %APPDATA%/9router/db, pt-...
  return false;
}

/** Families of strings in the same "template" shape, used for interpolation keys. */
export function toPlaceholderTemplate(s) {
  return s.replace(/\d+/g, "{n}");
}

/**
 * Extract strings from source.
 * @param {{repoRoot: string, dirs: {path: string, label: string, flat?: boolean}[]}} opts
 * @returns {{all: string[], localizable: string[], byScreen: Record<string, string[]>, byFile: Record<string, string[]>}}
 */
export function extractStrings({ repoRoot, dirs }) {
  const all = new Set();
  const byScreen = {};
  const byFile = {};

  for (const dir of dirs) {
    const rootPath = join(repoRoot, dir.path);
    const files = walk(rootPath);
    for (const file of files) {
      let src;
      try {
        src = readFileSync(file, "utf8");
      } catch {
        continue;
      }
      const screen = dir.flat
        ? dir.label
        : (relative(rootPath, file).split(sep)[0] || dir.label);
      const found = new Set();

      TEXT_RE.lastIndex = 0;
      let m;
      while ((m = TEXT_RE.exec(src)) !== null) {
        if (isTranslatableText(m[1])) found.add(m[1].trim());
      }

      ATTR_RE.lastIndex = 0;
      while ((m = ATTR_RE.exec(src)) !== null) {
        const value = m[2] ?? m[3] ?? m[4];
        if (value && isTranslatableText(value)) found.add(value.trim());
      }

      T_CALL_RE.lastIndex = 0;
      while ((m = T_CALL_RE.exec(src)) !== null) {
        const value = m[1] ?? m[2];
        if (value && isTranslatableText(value)) found.add(value.trim());
      }

      // Strings rendered through JSX expressions (ternaries / && guards).
      JSX_EXPR_RE.lastIndex = 0;
      while ((m = JSX_EXPR_RE.exec(src)) !== null) {
        for (const value of extractExpressionLiterals(m[1])) found.add(value);
      }

      // UI copy that lives in object props (nav items, card descriptors, menus).
      PROP_STRING_RE.lastIndex = 0;
      while ((m = PROP_STRING_RE.exec(src)) !== null) {
        const value = (m[1] ?? m[2] ?? "").trim();
        if (isTranslatableText(value)) found.add(value);
      }

      if (found.size === 0) continue;
      byFile[relative(repoRoot, file)] = [...found];
      byScreen[screen] = byScreen[screen] || new Set();
      for (const s of found) {
        all.add(s);
        byScreen[screen].add(s);
      }
    }
  }

  const sortedScreens = {};
  for (const [k, v] of Object.entries(byScreen).sort((a, b) => b[1].size - a[1].size)) {
    sortedScreens[k] = [...v].sort();
  }

  return {
    all: [...all].sort(),
    // Coverage math only considers strings that can actually differ per locale.
    localizable: [...all].filter((s) => !isNonLocalizable(s)).sort(),
    byScreen: sortedScreens,
    byFile,
  };
}

export const DEFAULT_DIRS = [
  { path: "src/app/(dashboard)/dashboard", label: "dashboard" },
  { path: "src/app/landing", label: "landing", flat: true },
  { path: "src/app/login", label: "login", flat: true },
  { path: "src/shared/components", label: "shared", flat: true },
];
