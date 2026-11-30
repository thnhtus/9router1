// Per-model Gemini Web UI mode selection + verification.
//
// The executor's real selection step: for each advertised model (and for the
// Extended Thinking control), it tries the corresponding UI control, then READS
// BACK the active-mode indicator to confirm the switch actually took effect
// before the caller is allowed to proceed.
//
// Selectors were first calibrated against a live Gemini Pro account on
// 2026-11-19. That calibration is no longer sufficient on its own: Google
// reshuffles the mode picker's `data-test-id`s and menu markup between
// releases, and a single hardcoded selector turns every such release into a
// hard 400 for the whole provider. So every step below resolves its control
// through a CANDIDATE LIST (most specific first) and falls back to a
// text/role scan of the live DOM.
//
// The design stays fail-closed: a click landing is never treated as success —
// only a confirmed read-back of the active-mode label / radio state is. If no
// candidate resolves, the caller gets a clear 400
// (`unsupported_control_for_provider`) instead of a response silently labeled
// with a model/mode that never actually ran.

// Mode-picker trigger. `bard-mode-menu-button` is the 2026-11-19 name; the rest
// cover the chip/button variants seen after it (`mode-menu-button`,
// `change-mode-button`) plus attribute/AI-code fallbacks.
const MODE_BUTTON_CANDIDATES = [
  '[data-test-id="bard-mode-menu-button"]',
  '[data-test-id="mode-menu-button"]',
  '[data-test-id="change-mode-button"]',
  '[data-test-id="mode-picker-button"]',
  'button[aria-haspopup="menu"][aria-label*="mode" i]',
  'button[aria-haspopup="listbox"][aria-label*="mode" i]',
];
const MODE_MENU_CANDIDATES = [
  'gem-menu[data-test-id="gem-mode-menu"]',
  'gem-menu[role="menu"]',
  'gem-menu',
  '[role="menu"][data-test-id*="mode" i]',
  '[role="menu"]',
];

// One option row inside the picker. `gem-menu-item[role="menuitemradio"]` is the
// 2026-11-19 markup; the rest cover plain role=menuitem / radio / li rows.
const MODE_ITEM_SELECTORS = [
  'gem-menu-item[role="menuitemradio"]',
  'gem-menu-item[role="menuitem"]',
  'gem-menu-item',
  '[role="menuitemradio"]',
  '[role="menuitem"]',
  '[role="radio"]',
];
const MODE_ITEM = MODE_ITEM_SELECTORS.join(",");

// Rows the UI shows but never switches to (paid tier teasers). Clicking one
// leaves the account in its previous mode, so they are excluded from both the
// failure-free match and the live model catalog.
const UPSELL_ROW_PATTERN = /\b(carbon|upsell|upgrade to|try pro|learn more)\b/i;

// Action rows in the same menu that are not modes (signed-out accounts see one).
const SIGN_IN_ROW_PATTERN = /\b(sign in|get more access)\b/i;

// Model -> Gemini UI mode map for the advertised ids. Keep the two catalogs in
// sync: an advertised model with no entry here fails closed as `unknown_model`.
export const GEMINI_WEB_MODEL_MODES = {
  "gemini-web-auto": {
    id: "gemini-web-auto",
    isDefault: false,
    itemText: /Adapts to your needs|\bAuto\b/i,
    indicatorPattern: /\bAuto\b/i,
  },
  "gemini-web-hydrogen": {
    id: "gemini-web-hydrogen",
    isDefault: false,
    // UI shows "Everyday help" with a "4 Hydrogen" loadout line; older builds
    // only carry the model name, so match either (never the bare word inside a
    // different mode's description — see matchesOnlyOwnRow in the unit test).
    itemText: /Hydrogen/,
    indicatorPattern: /\bHydrogen\b/i,
  },
  "gemini-web-neon": {
    id: "gemini-web-neon",
    isDefault: false,
    itemText: /Neon/,
    indicatorPattern: /\bNeon\b/i,
  },
};

// Pre-calibration gemini-web ids → closest real UI mode (backward compat).
const LEGACY_ALIASES = {
  "gemini-3.1-pro": "gemini-web-auto",
  "gemini-2.5-pro": "gemini-web-auto",
  "gemini-3.7-flash": "gemini-web-hydrogen",
  "gemini-3.1-flash-lite": "gemini-web-auto",
};


// Extended Thinking maps to the "Thinking level" radio most thorough option.
// Eligible accounts expose Low / Medium / High radios; we select High and only
// accept when it confirms as checked.
export const GEMINI_WEB_EXTENDED_THINKING_MODE = {
  id: "extended-thinking",
  isDefault: false,
  radioText: /^High\b/,
};

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** First candidate selector that resolves to a visible node, or null. */
async function firstVisible(page, selectors, timeoutMs) {
  const deadline = Date.now() + Math.max(timeoutMs, 1000);
  for (const selector of selectors) {
    const locator = page.locator(selector).first();
    const remaining = Math.max(deadline - Date.now(), 500);
    const visible = await locator.isVisible().catch(() => false);
    if (visible) return selector;
    // Give the page a chance to render before moving down the candidate list.
    await locator.waitFor({ state: "visible", timeout: remaining }).then(
      () => true,
      () => false
    );
    if (await locator.isVisible().catch(() => false)) return selector;
  }
  return null;
}

/** Text/role scan fallback: find the mode trigger by its visible label. */
async function findModeButtonByText(page) {
  const handle = await page
    .evaluateHandle(() => {
      const labels = /(mode|model)/i;
      const nodes = [...document.querySelectorAll('button,[role="button"],[role="combobox"]')];
      return (
        nodes.find((node) => {
          const aria = node.getAttribute("aria-label") || "";
          const text = (node.innerText || "").trim();
          return aria.match(labels) || (text && text.length <= 40 && text.match(labels) && node.getAttribute("aria-haspopup"));
        }) || null
      );
    })
    .catch(() => null);
  const element = handle?.asElement?.();
  if (!element) return null;
  await handle.dispose?.().catch(() => {});
  return element;
}

/** Resolve the mode-picker trigger; returns { locator } | { element } | null. */
async function resolveModeButton(page, timeoutMs) {
  const selector = await firstVisible(page, MODE_BUTTON_CANDIDATES, timeoutMs);
  if (selector) return { locator: page.locator(selector).first(), selector };
  const element = await findModeButtonByText(page);
  return element ? { element } : null;
}

async function openModePicker(page, timeoutMs) {
  const button = await resolveModeButton(page, timeoutMs);
  if (!button) return null;
  await page.keyboard.press("Escape").catch(() => {});
  await sleep(250);
  if (button.locator) await button.locator.click({ timeout: timeoutMs }).catch(() => null);
  else await button.element.click({ timeout: timeoutMs }).catch(() => null);

  const deadline = Date.now() + Math.max(timeoutMs, 1500);
  while (Date.now() < deadline) {
    for (const selector of MODE_MENU_CANDIDATES) {
      if (await page.locator(selector).first().isVisible().catch(() => false)) {
        return { button, menuSelector: selector };
      }
    }
    if ((await page.locator(MODE_ITEM).count().catch(() => 0)) > 0) {
      return { button, menuSelector: null };
    }
    await sleep(150);
  }
  return { button, menuSelector: null };
}

/** Visible label of the mode trigger ("Auto", "Hydrogen", …) or null. */
async function currentModeLabel(page, button) {
  const readLabel = async () => {
    if (!button?.locator) return null;
    const aria = await button.locator.getAttribute("aria-label").catch(() => null);
    return aria;
  };
  const aria = await readLabel();
  if (aria) {
    const m = /currently\s+([A-Za-z0-9. ]+)/i.exec(aria);
    if (m) return m[1].trim();
    const trailing = /,\s*([A-Za-z0-9. ]+)\s*$/i.exec(aria);
    if (trailing) return trailing[1].trim();
  }
  // Fallbacks: the trigger's own text, then any selected radio inside the menu.
  if (button?.locator) {
    const text = await button.locator.innerText().catch(() => null);
    if (text && text.trim()) return text.trim();
  }
  if (button?.element) {
    const text = await button.element.innerText().catch(() => null);
    if (text && text.trim()) return text.trim();
  }
  const checked = page.locator(`${MODE_ITEM}[aria-checked="true"], ${MODE_ITEM}[checked], ${MODE_ITEM}[aria-selected="true"]`).first();
  const checkedText = await checked.innerText().catch(() => null);
  return checkedText ? checkedText.trim() : null;
}

/**
 * True when gemini.google.com is showing its signed-out shell for this
 * browser context. Two independent markers, either is enough: a ServiceLogin
 * link (anonymous users get one) or the placeholder avatar Google serves for
 * "not signed in" (`…/a/default-user=`). A signed-out page still renders the
 * mode menu, which is exactly why a row click silently does nothing there.
 */
export async function isGeminiSignedOut(page) {
  return page
    .evaluate(() => {
      const login = document.querySelector('a[href*="accounts.google.com/ServiceLogin"]');
      if (login) return true;
      return !!document.querySelector('img[src*="/a/default-user"]');
    })
    .catch(() => false);
}

/**
 * Enumerate the picker's option rows. Used by both the mode switch (to pick a
 * row) and the live model catalog (to advertise whatever the account really
 * offers). Rows are returned in DOM order with their visible text split into
 * title/description.
 */
export async function readModeOptions(page, timeoutMs = 5000) {
  const opened = await openModePicker(page, timeoutMs);
  if (!opened) return { options: [], reason: "control_not_found" };

  const rows = await page
    .evaluate((itemSelector) => {
      const clean = (value) => (value || "").replace(/\u00a0/g, " ").trim();
      const isHidden = (node) => {
        const style = getComputedStyle(node);
        return node.hidden || style.display === "none" || style.visibility === "hidden" || node.offsetParent === null;
      };
      return [...document.querySelectorAll(itemSelector)]
        .filter((node) => !isHidden(node))
        .map((node, index) => {
          const testId = node.getAttribute("data-test-id") || "";
          const lines = clean(node.innerText)
            .split("\n")
            .map(clean)
            .filter(Boolean);
          const checked =
            node.getAttribute("aria-checked") === "true" || node.getAttribute("aria-selected") === "true";
          return {
            index,
            testId,
            text: lines.join(" "),
            title: lines[0] || "",
            description: lines.slice(1).join(" "),
            checked,
            // Only radio rows are modes. The picker also renders action rows
            // ("Sign in / Get more access", role=menuitem) that must never be
            // advertised as a model or clicked as a mode.
            isMode: node.getAttribute("aria-checked") !== null || node.getAttribute("aria-selected") !== null,
          };
        });
    }, MODE_ITEM)
    .catch(() => []);

  return { options: rows, reason: rows.length ? null : "control_not_found", opened };
}

function toIdPart(title) {
  return String(title || "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

/** Turn picker rows into advertised model descriptors (`gemini-web-<mode>`). */
export function optionsToModels(options = []) {
  const used = new Set();
  return options
    .filter(
      (option) =>
        option.title &&
        option.isMode !== false &&
        !UPSELL_ROW_PATTERN.test(option.text || "") &&
        !SIGN_IN_ROW_PATTERN.test(option.text || "")
    )
    .map((option) => {
      // Keep the already-advertised id when the row is a mode we know ("Everyday
      // help" IS gemini-web-hydrogen): saved combos, clients and the static
      // registry must keep resolving after a Google rename. Only genuinely new
      // rows get an id derived from their title.
      const canonical = Object.entries(GEMINI_WEB_MODEL_MODES).find(
        ([id, descriptor]) => !used.has(id) && descriptor.itemText.test(option.text || "")
      );
      const id = canonical ? canonical[0] : `gemini-web-${toIdPart(option.title) || option.index}`;
      used.add(id);
      return {
        id,
        name: option.description ? `Gemini Web (${option.title} — ${option.description})` : `Gemini Web (${option.title})`,
        title: option.title,
        description: option.description,
      };
    });
}

/**
 * Try to switch the live Gemini Web page to `descriptor`'s mode, then READ
 * BACK the active-mode indicator before reporting success. A click landing
 * is never itself treated as success — only a confirmed, pattern-matching
 * indicator is.
 */
export async function selectGeminiUiMode(page, descriptor, timeoutMs = 5000) {
  if (descriptor.isDefault) return { confirmed: true, descriptor };

  const { itemText, indicatorPattern } = descriptor;
  if (!itemText || !indicatorPattern) {
    return { confirmed: false, reason: "control_not_found", descriptor };
  }

  const { options, reason } = await readModeOptions(page, timeoutMs);
  if (reason === "control_not_found") return { confirmed: false, reason, descriptor };

  const matches = options.filter(
    (option) =>
      option.isMode !== false &&
      itemText.test(option.text) &&
      !UPSELL_ROW_PATTERN.test(option.text) &&
      !SIGN_IN_ROW_PATTERN.test(option.text)
  );
  const target = matches.find((option) => !option.checked) ?? matches[0];
  if (!target) {
    await page.keyboard.press("Escape").catch(() => {});
    return { confirmed: false, reason: "control_not_found", descriptor };
  }

  // Already the active mode (the page can open on it): no click needed, but the
  // indicator still has to confirm it below.
  if (!target.checked) {
    // A signed-out session renders the mode rows but cannot switch modes at
    // all — clicking one never takes effect (observed live 2026-11-30: the
    // click waits forever and the trigger stays "Auto"). Report that as its own
    // reason instead of blaming the indicator; the fix is re-logging.
    if (await isGeminiSignedOut(page)) {
      await page.keyboard.press("Escape").catch(() => {});
      return { confirmed: false, reason: "session_signed_out", descriptor };
    }
    await page
      .locator(MODE_ITEM)
      .nth(target.index)
      .click({ timeout: timeoutMs })
      .catch(() => null);
    await sleep(400);
  }

  // Two independent read-backs, either of which is enough: the trigger label
  // ("currently Hydrogen", or the row's own title on newer builds) and the
  // row's own checked state. Both come from the live page, neither from the
  // click we just made.
  return confirmActiveMode(page, descriptor, target, timeoutMs);
}

async function confirmActiveMode(page, descriptor, target, timeoutMs) {
  const opened = await resolveModeButton(page, timeoutMs);
  const label = await currentModeLabel(page, opened);
  const rowChecked = await page
    .locator(MODE_ITEM)
    .nth(target.index)
    .getAttribute("aria-checked")
    .catch(() => null);
  const labelConfirmed = !!label && (labelMatchesTitle(label, target.title) || descriptor.indicatorPattern.test(label));

  await page.keyboard.press("Escape").catch(() => {});
  await sleep(250);

  if (labelConfirmed || rowChecked === "true") return { confirmed: true, descriptor };
  return { confirmed: false, reason: label ? "indicator_mismatch" : "indicator_not_found", descriptor };
}

/** "Everyday help" vs the row title — the label can quote either name. */
function labelMatchesTitle(label, title) {
  if (!label || !title) return false;
  const norm = (value) => value.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
  const a = norm(label);
  const b = norm(title);
  return !!a && !!b && (a === b || a.includes(b) || b.includes(a));
}

export function resolveGeminiModelMode(modelId) {
  return GEMINI_WEB_MODEL_MODES[modelId] ?? GEMINI_WEB_MODEL_MODES[LEGACY_ALIASES[modelId]] ?? null;
}

/**
 * Descriptor for a model id that is not in the static map: the live catalog
 * advertises modes the map has never heard of (e.g. a new "Everyday help"
 * variant), so fall back to deriving the matcher from the id's own words —
 * `gemini-web-everyday-help` matches any row containing "everyday" / "help".
 * Unknown *legacy-shaped* ids still fail closed as `unknown_model`.
 */
export function deriveModeDescriptor(modelId) {
  const match = /^gemini-web-(?:mode-)?([a-z0-9-]+)$/i.exec(modelId || "");
  if (!match) return null;
  const words = match[1].split("-").filter((word) => word.length > 2);
  if (!words.length) return null;
  const pattern = new RegExp(words.map((word) => word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|"), "i");
  return { id: modelId, isDefault: false, itemText: pattern, indicatorPattern: pattern };
}

/** Select + verify the requested advertised model's Gemini UI mode. */
export async function selectGeminiModel(page, modelId, timeoutMs) {
  const descriptor = resolveGeminiModelMode(modelId) ?? deriveModeDescriptor(modelId);
  if (!descriptor) return { confirmed: false, reason: "unknown_model" };
  return selectGeminiUiMode(page, descriptor, timeoutMs);
}

/** Select + verify the Extended Thinking control. */
export async function selectGeminiExtendedThinking(page, timeoutMs = 5000) {
  const descriptor = GEMINI_WEB_EXTENDED_THINKING_MODE;
  const { options } = await readModeOptions(page, timeoutMs);
  const target = options.find(
    (option) => option.isMode !== false && descriptor.radioText.test(option.title || option.text)
  );
  if (!target) {
    await page.keyboard.press("Escape").catch(() => {});
    await sleep(250);
    return { confirmed: false, reason: "control_not_found", descriptor };
  }
  if (!target.checked) {
    await page
      .locator(MODE_ITEM)
      .nth(target.index)
      .click({ timeout: timeoutMs })
      .catch(() => null);
    await sleep(300);
  }
  const checked = await page.locator(MODE_ITEM).nth(target.index).getAttribute("aria-checked").catch(() => null);
  await page.keyboard.press("Escape").catch(() => {});
  await sleep(250);
  return checked === "true" || target.checked
    ? { confirmed: true, descriptor }
    : { confirmed: false, reason: "indicator_mismatch", descriptor };
}

const REASON_DETAIL = {
  unknown_model: "it is not one of the advertised, selectable gweb models",
  control_not_found: "the Gemini UI control used to switch modes was not found",
  indicator_not_found: "the active-mode indicator used to confirm the switch was not found",
  indicator_mismatch: "the active-mode indicator did not confirm the switch after attempting it",
  session_signed_out:
    "the connected Gemini web session is signed out, so its mode picker cannot switch modes. " +
    "Only the default mode answers while signed out — reconnect this provider's cookies to use " +
    "the other modes",
};

/**
 * Client-facing explanation for a failed-closed selection, safe to put
 * directly in a response body (no selector text, no stack trace).
 */
export function describeModeSelectionFailure(controlLabel, reason) {
  const detail = (reason && REASON_DETAIL[reason]) || "the switch could not be verified";
  return (
    `Model provider "gemini-web" could not verify that "${controlLabel}" is actually active in ` +
    `the Gemini web UI (${detail}). Rather than silently answering under a model/mode label that ` +
    'may not be accurate, the request was rejected with "unsupported_control_for_provider".'
  );
}
