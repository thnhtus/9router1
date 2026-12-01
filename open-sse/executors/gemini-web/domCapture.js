// DOM-based reply capture for the Gemini web client.
//
// The current Gemini web client streams chat turns over batchexecute rpcids
// that Google rotates freely (aPya6c at the time of writing), and those bodies
// cannot be re-read via CDP once the stream finishes. The DOM is the stable
// contract: assistant messages render into `model-response` bubbles, so we
// poll those and emit deltas as the text grows — immune to endpoint churn.

import { isGeminiSignedOut } from "./modeSelection.js";

const POLL_INTERVAL_MS = 400;
const STABLE_POLLS_DONE = 5;
// Safety valve: finish even if the thinking overlay never clears (UI change).
const STABLE_POLLS_FORCE = 20;
// Measured first-token landings on a warmed session: 6–32s typical, but a cold or
// rate-limited turn regularly takes 70–95s (probe on 2026-12-01: reply at 87s).
// At 30s those turns ended as "no first token" 503s that a retry then answered, so
// the first-token gate waits as long as the reply gate and only the reply gate
// decides failure.
const FIRST_TOKEN_TIMEOUT_MS = 75000;
const REPLY_TIMEOUT_MS = 120000;

// Gemini's app can render a request failure instead of an assistant bubble.
export class GeminiAppError extends Error {
  constructor(detail) {
    super(`Gemini app error: ${detail}`);
    this.name = "GeminiAppError";
  }
}

export function isGeminiAppError(text) {
  return (
    typeof text === "string" &&
    /sorry,?\s*something went wrong|something went wrong|try your request again|try again later|unusual traffic|verify you are human|encountering an error|try something else for you/i.test(text)
  );
}

const ASSISTANT_SELECTOR = "model-response, message-content";

const READ_REPLY_STATE = `(() => {
  const msgs = [...document.querySelectorAll(${JSON.stringify(ASSISTANT_SELECTOR)})];
  let last = '';
  let generating = false;
  if (msgs.length) {
    // KaTeX renders formulas as per-glyph spans, so raw innerText explodes one
    // character per line and duplicates the math when MathML + KaTeX both render.
    // Swap each .katex for its LaTeX source (annotation) on a detached clone
    // rendered offscreen, then read the text back — clone gets layout so
    // innerText keeps paragraph breaks.
    const clone = msgs[msgs.length - 1].cloneNode(true);
    Array.from(clone.querySelectorAll('.katex')).forEach((k) => {
      const tex = k.querySelector('annotation[encoding="application/x-tex"]')?.textContent || '';
      k.replaceWith(document.createTextNode(tex ? ' $' + tex + '$ ' : ' ' + (k.textContent || '').trim() + ' '));
    });
    const host = document.createElement('div');
    host.style.cssText = 'position:fixed;left:-10000px;top:0;width:700px';
    host.appendChild(clone);
    document.body.appendChild(host);
    last = (host.innerText || host.textContent || '').trim();
    host.remove();
  }
  generating = !!document.querySelector('[data-test-id="thinking-overlay-content"], button[aria-label*="Stop" i]');
  const bodyTail = (document.body?.innerText || "").slice(-2000);
  const appErrorPattern = /sorry,?\\s*something went wrong|something went wrong|try your request again|try again later|unusual traffic|verify you are human|encountering an error|try something else for you/gi;
  const appError = (bodyTail.match(appErrorPattern)?.[0] || "");
  const appErrorCount = (bodyTail.match(appErrorPattern) || []).length;
  return { count: msgs.length, lastText: last, generating, appError, appErrorCount };
})()`;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// Gemini's composer swallows a send when it re-renders between typing and the
// Enter/click, leaving the text sitting in the box with no user-query rendered —
// the caller then waits 30s for a reply that was never asked for. So: confirm
// the user bubble exists before returning, and retry the send itself.
const SEND_BUTTON = 'button[aria-label="Send message"], button.send-button, button[aria-label*="Send" i]';
const USER_BUBBLE_COUNT = "document.querySelectorAll('user-query').length";

/**
 * Read the composer's own text, so a leftover prompt from a swallowed send can
 * be cleared instead of being prepended to the next one.
 */
export async function readComposerText(page) {
  return page
    .evaluate(() =>
      (document.querySelector('.ql-editor, [contenteditable="true"]')?.innerText || "").trim()
    )
    .catch(() => "");
}

async function clearComposer(page) {
  if (!(await readComposerText(page))) return;
  await page.locator('.ql-editor, [contenteditable="true"]').first().click({ force: true }).catch(() => {});
  // Chrome on X11 (the executor's own user agent) ignores Meta; macOS needs it.
  await page.keyboard.press(process.platform === "darwin" ? "Meta+A" : "Control+A").catch(() => {});
  await page.keyboard.press("Backspace").catch(() => {});
  if (await readComposerText(page)) {
    // Quill keeps its own model, so a DOM wipe needs an input event to sync.
    await page
      .evaluate(() => {
        const ce = document.querySelector('.ql-editor, [contenteditable="true"]');
        if (!ce) return;
        ce.innerHTML = "<p><br></p>";
        ce.dispatchEvent(new Event("input", { bubbles: true }));
      })
      .catch(() => {});
  }
}

/**
 * Type the prompt and confirm Gemini actually accepted it (a user bubble
 * appeared). Returns the accepted prompt so a caller can retry the reply
 * against the same turn instead of re-sending it.
 *
 * @param {{page: any, prompt: string, attempts?: number, timeoutMs?: number}} args
 * @returns {Promise<{sent: boolean, attempts: number, leftInComposer: string}>}
 */
export async function sendGeminiPrompt({ page, prompt, attempts = 3, timeoutMs = 4000 }) {
  const composer = page.locator('.ql-editor, [contenteditable="true"]').first();
  for (let attempt = 1; attempt <= attempts; attempt++) {
    await clearComposer(page);
    const before = await page.evaluate(USER_BUBBLE_COUNT).catch(() => 0);
    await composer.click({ force: attempt > 1 }).catch(() => {});
    await page.keyboard.insertText(prompt);
    await page.waitForTimeout(250);
    const sendBtn = page.locator(SEND_BUTTON).first();
    const clicked = (await sendBtn.count()) > 0
      ? await sendBtn.click({ timeout: 2500, force: attempt > 1 }).then(() => true).catch(() => false)
      : false;
    if (!clicked) await page.keyboard.press("Enter").catch(() => {});
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      await page.waitForTimeout(200);
      const now = await page.evaluate(USER_BUBBLE_COUNT).catch(() => before);
      if (now > before) return { sent: true, attempts: attempt, leftInComposer: "" };
    }
    // A swallowed send can still show an overlay on the composer; pressing
    // Enter once more is usually what unblocks it.
    await page.keyboard.press("Enter").catch(() => {});
    await page.waitForTimeout(600);
    const now = await page.evaluate(USER_BUBBLE_COUNT).catch(() => before);
    if (now > before) return { sent: true, attempts: attempt, leftInComposer: "" };
  }
  return { sent: false, attempts, leftInComposer: await readComposerText(page) };
}

// Gemini appends follow-up suggestion chips to the answer text. They have no
// stable class we can rely on, so cut the trailing block: a heading line ending
// with ':' or '?' that asks the reader to continue, followed only by short
// title-like lines. Answers that merely contain a "Step 3:" heading keep their
// body because the lines after it are prose, not short titles.
// Chip headings are short prompts that end in "?" (e.g. "Want to see the simple
// science recipe behind photosynthesis?") or ":" (e.g. "Explore related...:").
// A "?" heading is treated as a chip prompt structurally — Gemini only emits
// these as trailing suggestion chips, and requiring a keyword misses novel
// phrasings (e.g. "Want to see...?"). A ":" heading still needs a chip-like
// keyword so ordinary section labels ("Step 3:", "Note:") are not stripped.
const CHIP_HEADING_KEYWORDS = /\b(?:want|see|show|know|learn|explore|verify|extend|generalize|test|practice|quiz|check|try|compare|calculate|more|deeper|further|related|continue|next|also|another)\b/i;

function isChipTitle(line) {
  const t = line.trim();
  return t.length > 0 && t.length <= 110 && !/[.;:]$/.test(t);
}

export function cleanReplyText(text) {
  const lines = (text || "").split("\n");
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    const line = lines[i].trim();
    if (!line) continue;
    const isQuestion = line.endsWith("?");
    const isColon = line.endsWith(":");
    if (!isQuestion && !isColon) continue;
    if (line.length > 110) continue;
    if (isColon && !CHIP_HEADING_KEYWORDS.test(line)) continue;
    const tail = lines.slice(i + 1).map((l) => l.trim()).filter(Boolean);
    if (tail.length >= 1 && tail.length <= 4 && tail.every(isChipTitle)) {
      return lines.slice(0, i).join("\n").trim();
    }
  }
  return (text || "").trim();
}

export async function readReplyState(page) {
  try {
    const st = (await page.evaluate(READ_REPLY_STATE)) || { count: 0, lastText: "", generating: false };
    return { ...st, lastText: cleanReplyText(st.lastText) };
  } catch {
    // Page navigating mid-poll — treat as "no change yet".
    return { count: 0, lastText: "", generating: false };
  }
}

/**
 * Wait for the assistant reply that follows the just-sent message and return
 * its full text. `onDelta` (when given) receives each incremental chunk as the
 * bubble streams.
 *
 * Interim bubble texts ("Searching the web" …) are replaced wholesale by the
 * real answer while the thinking overlay is up, so deltas are only emitted
 * once the overlay is gone — a client must never receive an interim status as
 * content. Completion: unchanged text for STABLE_POLLS_DONE polls with the
 * overlay gone (STABLE_POLLS_FORCE fires regardless, as a UI-change valve).
 */
export async function waitForGeminiReply({
  page,
  baseCount = 0,
  baseText = "",
  timeoutMs = REPLY_TIMEOUT_MS,
  firstTokenMs = FIRST_TOKEN_TIMEOUT_MS,
  signal,
  onDelta,
}) {
  const started = Date.now();
  let emitted = "";
  let last = null;
  let stable = 0;
  let gotFirst = false;

  while (true) {
    if (signal?.aborted) throw new Error("Request aborted");
    const elapsed = Date.now() - started;
    if (elapsed > timeoutMs) throw new Error("Gemini reply timed out");
    if (!gotFirst && elapsed > firstTokenMs) {
      const st2 = await readReplyState(page);
      if (st2.appError) throw new GeminiAppError(st2.appError);
      // A signed-out session swallows the message: the composer accepts the text
      // and no bubble ever appears, so the bare timeout reads like a provider
      // outage. Name the real cause instead.
      const signedOut = await isGeminiSignedOut(page).catch(() => false);
      throw new Error(signedOut
        ? "no first token from Gemini. The page renders the signed-out shell but a session in that state still answers (measured), so this is most likely a stalled turn; retrying usually works. If every attempt ends here, reconnect the provider's cookies."
        : "no first token from Gemini");
    }
    await sleep(POLL_INTERVAL_MS);

    const st = await readReplyState(page);
    const text = st.lastText || "";
    if (st.appError && !gotFirst) throw new GeminiAppError(st.appError);
    const isNew = st.count > baseCount || (text && text !== baseText);
    if (!isNew || !text) continue;

    gotFirst = true;
    if (text !== last) {
      last = text;
      stable = 0;
    } else {
      stable++;
    }

    if (!st.generating && text !== emitted) {
      const delta = text.startsWith(emitted) ? text.slice(emitted.length) : text;
      if (delta) {
        emitted = text;
        onDelta?.(delta, text);
      }
    }
    if (stable >= STABLE_POLLS_FORCE) return emitted || text;
    if (!st.generating && stable >= STABLE_POLLS_DONE && text === emitted) return emitted;
  }
}
