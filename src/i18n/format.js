"use client";

import { DEFAULT_LOCALE, normalizeLocale } from "./config";

// The locale is kept in a module-level variable so callers that only imported
// the formatter (and never re-render) still see the active locale. It is
// updated by `setFormatLocale()`, which the runtime calls on every locale
// change before re-processing the DOM.
let activeLocale = DEFAULT_LOCALE;

export function setFormatLocale(locale) {
  activeLocale = normalizeLocale(locale);
}

export function getFormatLocale() {
  return activeLocale;
}

// Intl.Locale needs a valid tag; some of our app locales are region-tagged and
// already valid ("zh-CN", "pt-BR"). Everything else passes through untouched.
function intlLocale(locale) {
  return normalizeLocale(locale || activeLocale);
}

const numberCache = new Map();

function numberFormatter(options) {
  const key = JSON.stringify(options || {});
  const cacheKey = `${activeLocale}:${key}`;
  let fmt = numberCache.get(cacheKey);
  if (!fmt) {
    try {
      fmt = new Intl.NumberFormat(intlLocale(), options);
    } catch {
      fmt = new Intl.NumberFormat(DEFAULT_LOCALE, options);
    }
    numberCache.set(cacheKey, fmt);
  }
  return fmt;
}

/**
 * Format a number using the active locale's separators and digit system.
 * Falls back to the raw string if the value cannot be coerced.
 */
export function formatNumber(value, options) {
  if (value === null || value === undefined || value === "") return "";
  const num = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(num)) return String(value);
  try {
    return numberFormatter(options).format(num);
  } catch {
    return String(value);
  }
}

export function formatCompactNumber(value) {
  return formatNumber(value, { notation: "compact", maximumFractionDigits: 1 });
}

export function formatPercent(value, options) {
  const num = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(num)) return String(value);
  try {
    return numberFormatter({ style: "percent", ...(options || {}) }).format(num);
  } catch {
    return String(value);
  }
}

const dateCache = new Map();

function dateFormatter(options) {
  const key = JSON.stringify(options || {});
  const cacheKey = `${activeLocale}:${key}`;
  let fmt = dateCache.get(cacheKey);
  if (!fmt) {
    try {
      fmt = new Intl.DateTimeFormat(intlLocale(), options);
    } catch {
      fmt = new Intl.DateTimeFormat(DEFAULT_LOCALE, options);
    }
    dateCache.set(cacheKey, fmt);
  }
  return fmt;
}

function toDate(value) {
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value;
  if (typeof value === "number") {
    const d = new Date(value);
    return Number.isNaN(d.getTime()) ? null : d;
  }
  if (typeof value === "string") {
    const d = new Date(value);
    return Number.isNaN(d.getTime()) ? null : d;
  }
  return null;
}

/**
 * Locale-aware date. Defaults to a short numeric date (the shape the dashboard
 * uses for "last updated" timestamps).
 */
export function formatDate(value, options) {
  const d = toDate(value);
  if (!d) return value === null || value === undefined ? "" : String(value);
  try {
    return dateFormatter(options || { year: "numeric", month: "2-digit", day: "2-digit" }).format(d);
  } catch {
    return String(value);
  }
}

export function formatDateTime(value, options) {
  const d = toDate(value);
  if (!d) return value === null || value === undefined ? "" : String(value);
  try {
    return dateFormatter(
      options || {
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
      },
    ).format(d);
  } catch {
    return String(value);
  }
}

export function formatTime(value, options) {
  const d = toDate(value);
  if (!d) return value === null || value === undefined ? "" : String(value);
  try {
    return dateFormatter(options || { hour: "2-digit", minute: "2-digit" }).format(d);
  } catch {
    return String(value);
  }
}

export function formatRelativeTime(value, now = Date.now()) {
  const d = toDate(value);
  if (!d) return value === null || value === undefined ? "" : String(value);
  const diffMs = d.getTime() - now;
  const abs = Math.abs(diffMs);
  const rtf = new Intl.RelativeTimeFormat(intlLocale(), { numeric: "auto" });
  const units = [
    ["year", 31536000000],
    ["month", 2592000000],
    ["day", 86400000],
    ["hour", 3600000],
    ["minute", 60000],
    ["second", 1000],
  ];
  for (const [unit, ms] of units) {
    if (abs >= ms || unit === "second") {
      return rtf.format(Math.round(diffMs / ms), unit);
    }
  }
  return rtf.format(0, "second");
}
