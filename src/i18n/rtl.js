"use client";

/**
 * Direction helpers for right-to-left locales.
 *
 * The dashboard sets `dir` on <html> from the active locale, but individual
 * islands (charts, code panes, tables of model ids) sometimes need to stay LTR
 * inside an RTL page. These helpers keep the rule in one place instead of
 * scattering `dir="rtl"` strings across components.
 */

import { RTL_LOCALES, DEFAULT_LOCALE, normalizeLocale } from "./config";

const RTL_SET = new Set(RTL_LOCALES);
const DIRS = new Set(["rtl", "ltr"]);

/** True when the locale is written right-to-left. */
export function isRTL(locale) {
  if (!locale) return false;
  return RTL_SET.has(normalizeLocale(locale));
}

/** "rtl" | "ltr" for a locale (always a concrete direction, never "auto"). */
export function getDir(locale) {
  return isRTL(locale) ? "rtl" : "ltr";
}

/**
 * Accept either a locale or an explicit direction and return a valid direction.
 * Lets a component take `dir` as a prop without callers having to know which
 * of the two they are passing.
 */
export function toDirection(value) {
  if (typeof value === "string" && DIRS.has(value)) return value;
  if (typeof value === "string" && value.trim()) return getDir(value);
  return "ltr";
}

/** Ready-to-spread attributes for a wrapper element. */
export function dirAttrs(locale = DEFAULT_LOCALE) {
  const lang = typeof locale === "string" && locale.trim() ? locale.trim() : DEFAULT_LOCALE;
  return { dir: toDirection(lang), lang };
}

/** Apply a locale's direction to <html>. Safe during SSR (no-ops). */
export function setDocumentDirection(locale) {
  if (typeof document === "undefined") return;
  const { dir, lang } = dirAttrs(locale);
  document.documentElement.dir = dir;
  document.documentElement.lang = lang;
}
