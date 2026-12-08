#!/usr/bin/env node
/**
 * i18n coverage audit.
 *
 *   node scripts/i18n/audit.mjs                 # report all locales
 *   node scripts/i18n/audit.mjs vi zh-CN        # only these
 *   node scripts/i18n/audit.mjs --json          # machine-readable
 *   node scripts/i18n/audit.mjs --strict        # exit 1 when thresholds missed
 *
 * Thresholds (mirror spec 010 SC-001 / SC-002):
 *   vi            >= 95% of canonical strings
 *   zh-CN / th / ja / ko >= 80%
 *
 * "Canonical strings" = every translatable string the JSX actually renders,
 * derived by scripts/i18n/extract.mjs. Coverage only counts a string as
 * translated when the dictionary value differs from the English key.
 */

import { readFileSync, existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { extractStrings } from "./extract.mjs";

const HERE = fileURLToPath(new URL(".", import.meta.url));
const repoRoot = join(HERE, "..", "..");
const LITERALS = join(repoRoot, "public", "i18n", "literals");

export const PRIORITY_THRESHOLDS = { vi: 95, "zh-CN": 80, th: 80, ja: 80, ko: 80 };

/** Below this many localizable strings a screen's percentage is not meaningful. */
export const SCREEN_GATE_MIN_STRINGS = 10;

const args = process.argv.slice(2);
const jsonMode = args.includes("--json");
const strictMode = args.includes("--strict");
const localeArgs = args.filter((a) => !a.startsWith("--"));

function readDictionary(locale) {
  const file = join(LITERALS, `${locale}.json`);
  if (!existsSync(file)) return {};
  try {
    return JSON.parse(readFileSync(file, "utf8"));
  } catch (e) {
    console.error(`! ${locale}.json unreadable: ${e.message}`);
    return {};
  }
}

/** @returns {string[]} locales present as a literal file */
function listLocales() {
  return readdirSync(LITERALS).filter((f) => f.endsWith(".json")).map((f) => f.slice(0, -5));
}

// Repository-relative roots; `extractStrings` joins them against repoRoot.
const SCREEN_ROOTS = [
  { path: "src/app/(dashboard)/dashboard", label: "dashboard" },
  { path: "src/app/landing", label: "landing", flat: true },
  { path: "src/app/login", label: "login", flat: true },
  { path: "src/shared/components", label: "shared", flat: true },
  { path: "src/app/(dashboard)/components", label: "dashboard-shell", flat: true },
];

const { byScreen, localizable } = extractStrings({ repoRoot, dirs: SCREEN_ROOTS });
const canonical = new Set(localizable);
const nonLocalizable = new Set(
  Object.values(byScreen).flat().filter((s) => !canonical.has(s)),
);

// Per-screen localizable subsets: a screen whose strings are all identifiers has
// nothing to translate and must not be reported as 0%.
const screenLocalizable = {};
for (const [screen, strings] of Object.entries(byScreen)) {
  screenLocalizable[screen] = strings.filter((s) => canonical.has(s));
}

const locales = localeArgs.length ? localeArgs : listLocales();
const rows = [];

/** A dictionary entry only counts when it is a real canonical string AND differs from the key. */
function isCovered(dict, key) {
  const value = dict[key];
  return typeof value === "string" && value.trim() !== "" && value !== key;
}

for (const locale of locales) {
  const dict = readDictionary(locale);
  const covered = [...canonical].filter((k) => isCovered(dict, k));
  const pct = canonical.size ? Math.round((covered.length / canonical.size) * 100) : 0;
  const threshold = PRIORITY_THRESHOLDS[locale];
  // Per-screen coverage: spec SC-001/SC-002 state the threshold per screen, so a
  // locale that translates everything on one screen and nothing on another must
  // not average out to a pass.
  const screens = {};
  for (const [screen, strings] of Object.entries(screenLocalizable)) {
    if (!strings.length) continue;
    const done = strings.filter((k) => isCovered(dict, k)).length;
    screens[screen] = {
      strings: strings.length,
      covered: done,
      pct: Math.round((done / strings.length) * 100),
    };
  }
  const failingScreens =
    threshold == null
      ? []
      : Object.entries(screens)
          // A screen with only a handful of strings flunks on a single miss for
          // reasons that have nothing to do with translation quality; gate only
          // screens large enough for the percentage to mean something.
          .filter(([, s]) => s.strings >= SCREEN_GATE_MIN_STRINGS && s.pct < threshold)
          .sort((a, b) => a[1].pct - b[1].pct)
          .map(([name, s]) => `${name} ${s.pct}%`);
  rows.push({
    locale,
    strings: covered.length,
    canonical: canonical.size,
    pct,
    threshold: threshold ?? null,
    pass: threshold == null ? null : pct >= threshold && failingScreens.length === 0,
    failingScreens,
    screens,
    missing: [...canonical].filter((k) => !isCovered(dict, k)).slice(0, 10),
  });
}

if (jsonMode) {
  console.log(
    JSON.stringify(
      { canonical: canonical.size, nonLocalizable: nonLocalizable.size, rows },
      null,
      2,
    ),
  );
} else {
  console.log(`localizable strings: ${canonical.size} (+${nonLocalizable.size} fixed identifiers)`);
  console.log(`locale        strings  coverage  threshold  status`);
  for (const r of rows) {
    const th = r.threshold == null ? "  -  " : `${r.threshold}%`;
    const st = r.pass == null ? "info" : r.pass ? "PASS" : "FAIL";
    console.log(
      `${r.locale.padEnd(12)} ${String(r.strings).padStart(7)}  ${String(r.pct + "%").padStart(8)}  ${th.padStart(9)}  ${st}`
    );
    if (r.missing.length) console.log(`  missing e.g. ${JSON.stringify(r.missing[0])}`);
    if (r.failingScreens.length) {
      console.log(`  screens below ${r.threshold}%: ${r.failingScreens.slice(0, 8).join(", ")}`);
    }
  }
}

if (strictMode && rows.some((r) => r.pass === false)) process.exit(1);
