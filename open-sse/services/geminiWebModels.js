/**
 * Live model catalog for the `gemini-web` provider.
 *
 * The advertised models ARE the mode-picker rows on gemini.google.com
 * ("Auto", "Everyday help / 4 Hydrogen", "Deeper analysis / 4 Neon", …), so the
 * only truthful source is that picker on the connected account's own session.
 * Reading it once and advertising the real rows means a Google rename or a new
 * mode shows up in the dashboard instead of becoming a 400 at request time.
 *
 * Failure is always soft: any error returns `{ models: [], warning }` so the
 * dashboard falls back to the static registry.
 */
import crypto from "node:crypto";
import { loadRuntimeDep } from "./lazyRuntime.js";
import {
  launchChromiumWithFallback,
  resolveSystemChromeExecutable,
} from "../executors/browserExecutableCheck.js";
import { acquireGeminiBrowser, releaseGeminiBrowser } from "../executors/gemini-web/browserLease.js";
import { readModeOptions, optionsToModels, isGeminiSignedOut } from "../executors/gemini-web/modeSelection.js";
import { normalizeGeminiCookieInput } from "../utils/geminiCookies.js";
import { toPlaywrightCookies } from "../utils/webCookieAuth.js";

const GEMINI_URL = "https://gemini.google.com/app";
const GEMINI_USER_AGENT =
  "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/149.0.0.0 Safari/537.36";
const CACHE_TTL_MS = 5 * 60 * 1000;

/** @type {Map<string, { expiresAt: number, models: object[] }>} */
const catalogCache = new Map();

function readCookie(credentials) {
  const raw =
    credentials?.apiKey ||
    credentials?.cookie ||
    credentials?.providerSpecificData?.cookie ||
    "";
  return normalizeGeminiCookieInput(String(raw));
}

function cacheKey(cookie) {
  return crypto.createHash("sha256").update(`gemini-web:${cookie}`).digest("hex");
}

async function readCatalogFromUi(cookie) {
  const { chromium } = await loadRuntimeDep("playwright-core");
  const executablePath = resolveSystemChromeExecutable();
  const launchOptions = { headless: true };
  if (executablePath) launchOptions.executablePath = executablePath;
  const browser = await acquireGeminiBrowser(() => launchChromiumWithFallback(chromium, launchOptions));
  let context;
  try {
    context = await browser.newContext({ userAgent: GEMINI_USER_AGENT });
    await context.addCookies(toPlaywrightCookies(cookie, ".google.com"));
    const page = await context.newPage();
    await page.goto(GEMINI_URL, { waitUntil: "domcontentloaded", timeout: 25000 });
    const { options, reason } = await readModeOptions(page, 8000);
    if (reason) throw new Error("Gemini mode picker not found on the live page");
    // Keep the rows (they are real), but say so when the session behind them is
    // signed out: every row except the default then fails at request time.
    const signedOut = await isGeminiSignedOut(page);
    return {
      models: optionsToModels(options),
      warning: signedOut
        ? "This Gemini web session is signed out — the mode list is real, but only the " +
          "default mode can answer. Reconnect the cookies to use the other modes."
        : null,
    };
  } finally {
    await context?.close().catch(() => {});
    releaseGeminiBrowser(browser);
  }
}

/**
 * Resolve the live Gemini Web mode catalog for one connection.
 * `options.forceRefresh` skips the 5-minute cache (dashboard "reload" button).
 */
export async function resolveGeminiWebModels(credentials, options = {}) {
  const cookie = readCookie(credentials);
  if (!cookie) return { models: [], warning: "No Gemini cookie on this connection." };

  const key = cacheKey(cookie);
  const now = Date.now();
  if (!options.forceRefresh) {
    const cached = catalogCache.get(key);
    if (cached?.expiresAt > now) return { models: cached.models };
  }

  try {
    const { models, warning } = await readCatalogFromUi(cookie);
    if (!models.length) return { models: [], warning: "Gemini mode picker returned no rows." };
    catalogCache.set(key, { expiresAt: now + CACHE_TTL_MS, models, warning });
    return warning ? { models, warning } : { models };
  } catch (error) {
    return { models: [], warning: `Could not read Gemini Web modes: ${error?.message || error}` };
  }
}

export function clearGeminiWebModelCache() {
  catalogCache.clear();
}
