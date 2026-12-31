import { NextResponse } from "next/server";
import { readFile, readdir } from "node:fs/promises";
import path from "node:path";
import { LOCALES, LOCALE_NAMES } from "@/i18n/config";

export const dynamic = "force-dynamic";

// Served from the repo root in dev and from the standalone dir in prod
// (copy-standalone-assets.mjs copies CHANGES.md + i18n/CHANGES.*.md beside server.js).
const ROOT = process.cwd();
const ENTRY_FILE = "CHANGES.md";
const UPSTREAM_FILE = "CHANGELOG.md";
const TRANSLATION_DIR = "i18n";
const TRANSLATION_RE = /^CHANGES\.([A-Za-z0-9_-]+)\.md$/;

async function availableTranslations() {
  let entries = [];
  try {
    entries = await readdir(path.join(ROOT, TRANSLATION_DIR));
  } catch {
    return [];
  }
  const locales = entries.map((name) => TRANSLATION_RE.exec(name)?.[1]).filter(Boolean);
  const ordered = [...LOCALES.filter((l) => locales.includes(l)), ...locales.filter((l) => !LOCALES.includes(l))];
  return ordered.map((locale) => ({ locale, name: LOCALE_NAMES[locale] || locale }));
}

function resolveFile(file, translations) {
  if (file === ENTRY_FILE || file === UPSTREAM_FILE) return file;
  const match = /^i18n\/(CHANGES\.([A-Za-z0-9_-]+)\.md)$/.exec(file || "");
  if (!match) return null;
  return translations.some((t) => t.locale === match[2]) ? path.join(TRANSLATION_DIR, match[1]) : null;
}

export async function GET(request) {
  const { searchParams } = new URL(request.url);
  const translations = await availableTranslations();
  const requested = searchParams.get("file");

  if (!requested) {
    return NextResponse.json({ default: ENTRY_FILE, upstream: UPSTREAM_FILE, translations });
  }

  const file = resolveFile(requested, translations);
  if (!file) {
    return NextResponse.json({ error: "Unknown changelog file" }, { status: 400 });
  }

  try {
    const content = await readFile(/*turbopackIgnore: true*/ path.join(/*turbopackIgnore: true*/ ROOT, file), "utf8");
    return NextResponse.json({ file, content });
  } catch {
    return NextResponse.json({ error: `Not found: ${file}` }, { status: 404 });
  }
}
