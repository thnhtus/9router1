export const LOCALES = [
  "en",
  "vi",
  "zh-CN",
  "zh-TW",
  "ja",
  "pt-BR",
  "pt-PT",
  "ko",
  "es",
  "de",
  "fr",
  "he",
  "ar",
  "ru",
  "pl",
  "cs",
  "nl",
  "tr",
  "uk",
  "tl",
  "id",
  "km",
  "th",
  "hi",
  "bn",
  "ur",
  "ro",
  "sv",
  "it",
  "el",
  "hu",
  "fi",
  "da",
  "no",
  "fa",
];
export const DEFAULT_LOCALE = "en";
export const LOCALE_COOKIE = "locale";

/**
 * Locales written right-to-left. Their `<html dir>` becomes "rtl" and the
 * dashboard relies on logical CSS properties (ms-/me-/start/end) to mirror.
 */
export const RTL_LOCALES = ["ar", "he", "fa", "ur"];

export const LOCALE_NAMES = {
  en: "English",
  vi: "Tiếng Việt",
  "zh-CN": "简体中文",
  "zh-TW": "繁體中文",
  ja: "日本語",
  "pt-BR": "Português (Brasil)",
  "pt-PT": "Português (Portugal)",
  ko: "한국어",
  es: "Español",
  de: "Deutsch",
  fr: "Français",
  he: "עברית",
  ar: "العربية",
  ru: "Русский",
  pl: "Polski",
  cs: "Čeština",
  nl: "Nederlands",
  tr: "Türkçe",
  uk: "Українська",
  tl: "Tagalog",
  id: "Indonesia",
  th: "ไทย",
  km: "ខ្មែរ",
  hi: "हिन्दी",
  bn: "বাংলা",
  ur: "اردو",
  ro: "Română",
  sv: "Svenska",
  it: "Italiano",
  el: "Ελληνικά",
  hu: "Magyar",
  fi: "Suomi",
  da: "Dansk",
  no: "Norsk",
  fa: "فارسی",
};

export function normalizeLocale(locale) {
  if (!locale || typeof locale !== "string") {
    return DEFAULT_LOCALE;
  }
  const exact = matchLocale(locale);
  if (exact) return exact;
  // Accept a BCP-47 variant such as `vi-VN` / `de-AT` by falling back to the
  // base language when that base is a supported locale.
  const base = locale.split("-")[0];
  return matchLocale(base) || DEFAULT_LOCALE;
}

/** Exact locale match, then alias, then case-insensitive match. */
function matchLocale(locale) {
  if (LOCALES.includes(locale)) return locale;

  const alias = LOCALE_ALIASES[locale] || LOCALE_ALIASES[locale.toLowerCase()];
  if (alias) return alias;

  const lower = locale.toLowerCase();
  return LOCALES.find((l) => l.toLowerCase() === lower) || null;
}

/** Non-BCP-47 tags browsers and older clients still send. */
const LOCALE_ALIASES = {
  zh: "zh-CN",
  "zh-cn": "zh-CN",
  "zh-hans": "zh-CN",
  "zh-tw": "zh-TW",
  "zh-hk": "zh-TW",
  "zh-hant": "zh-TW",
  pt: "pt-BR",
  "pt-br": "pt-BR",
  "pt-pt": "pt-PT",
  iw: "he",
  in: "id",
  "in-id": "id",
  nb: "no",
  nn: "no",
  fil: "tl",
};

export function isSupportedLocale(locale) {
  return LOCALES.includes(normalizeLocale(locale)) && Boolean(locale);
}

export function isRtlLocale(locale) {
  return RTL_LOCALES.includes(normalizeLocale(locale));
}

export function getLocaleDirection(locale) {
  return isRtlLocale(locale) ? "rtl" : "ltr";
}
