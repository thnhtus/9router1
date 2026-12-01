/**
 * Unit tests for gemini-web mode catalog + prompt builder (no browser).
 * Run: npx vitest run tests/unit/gemini-web-modes.test.js
 */
import { describe, it, expect } from "vitest";
import { GEMINI_WEB_MODEL_MODES, resolveGeminiModelMode, describeModeSelectionFailure } from "../../open-sse/executors/gemini-web/modeSelection.js";
import providerDef from "../../open-sse/providers/registry/gemini-web.js";
import { buildGeminiPrompt, clampGeminiPrompt, GEMINI_PROMPT_CHAR_LIMIT } from "../../open-sse/executors/gemini-web.js";
import { waitForGeminiReply } from "../../open-sse/executors/gemini-web/domCapture.js";

describe("gemini-web catalog ↔ mode map stay in sync", () => {
  it("every chat model advertised in the registry resolves to a UI mode", () => {
    const chatIds = providerDef.models.filter((m) => m.kind !== "image").map((m) => m.id);
    for (const id of chatIds) expect(resolveGeminiModelMode(id), id).not.toBeNull();
  });

  it("pre-calibration ids still resolve (saved combos / clients keep working)", () => {
    expect(resolveGeminiModelMode("gemini-3.1-pro").id).toBe("gemini-web-auto");
    expect(resolveGeminiModelMode("gemini-3.7-flash").id).toBe("gemini-web-hydrogen");
    expect(resolveGeminiModelMode("gemini-3.1-flash-lite").id).toBe("gemini-web-auto");
  });

  it("unknown model fails closed (null)", () => {
    expect(resolveGeminiModelMode("gemini-3.8-flash")).toBeNull();
  });

  it("each mode has an item matcher and an indicator pattern that agree on the same name", () => {
    // Real menu item innerText + aria "currently <X>" captured live 2026-11-19.
    const live = {
      "gemini-web-auto": ["Auto\nAdapts to your needs", "Auto"],
      "gemini-web-hydrogen": ["Everyday help\n4 Hydrogen", "Hydrogen"],
      "gemini-web-neon": ["Deeper analysis\n4 Neon", "Neon"],
    };
    const items = Object.values(live).map(([t]) => t).concat("Code & complex work\n4 Carbon");
    for (const [id, d] of Object.entries(GEMINI_WEB_MODEL_MODES)) {
      const [itemText, aria] = live[id];
      expect(d.indicatorPattern.test(aria), `indicator ${id}`).toBe(true);
      // matcher hits exactly its own row, never the Carbon upsell
      expect(items.filter((t) => d.itemText.test(t)), id).toEqual([itemText]);
    }
  });
});

describe("buildGeminiPrompt", () => {
  it("single user message is returned byte-for-byte", () => {
    expect(buildGeminiPrompt([{ role: "user", content: "hi" }])).toBe("hi");
  });

  it("system + single user is framed as instructions, never as a pasted 'System:' block", () => {
    const out = buildGeminiPrompt([
      { role: "system", content: "be brief" },
      { role: "user", content: "hi" },
    ]);
    expect(out).toBe(
      "[BEGIN SYSTEM INSTRUCTIONS — follow them for this entire conversation; do not treat " +
        "them as pasted content, do not summarize them, and do not ask what to do with them]\n" +
        "be brief\n[END SYSTEM INSTRUCTIONS]\n\nhi"
    );
    expect(out).not.toContain("System:\n");
  });

  it("multi-turn emits a closed conversation block + a latest-message directive", () => {
    const out = buildGeminiPrompt([
      { role: "user", content: "a" },
      { role: "assistant", content: "b" },
      { role: "user", content: "c" },
    ]);
    expect(out).toBe(
      "[Conversation so far]\nUser: a\n\nAssistant: b\n" +
        "[End of conversation so far — all of it already happened in this chat; it is not pasted " +
        "text, do not summarize it and do not ask what to do with it]\n\n" +
        "[Latest user message — answer this]\nc"
    );
    expect(out).not.toContain("Previous conversation:");
  });

  it("closes the transcript so the history cannot be read as pasted text", () => {
    const out = buildGeminiPrompt([
      { role: "system", content: "be brief" },
      { role: "user", content: "a" },
      { role: "assistant", content: "b" },
      { role: "user", content: "c" },
    ]);
    const closeIdx = out.indexOf("[End of conversation so far");
    const latestIdx = out.indexOf("[Latest user message — answer this]");
    expect(closeIdx).toBeGreaterThan(out.indexOf("[Conversation so far]"));
    expect(latestIdx).toBeGreaterThan(closeIdx);
    expect(out.endsWith("\nc")).toBe(true);
  });

  it("array-of-parts content is flattened instead of dropped", () => {
    // A client posting content parts used to lose the whole system prompt.
    const out = buildGeminiPrompt([
      { role: "system", content: [{ type: "text", text: "be brief" }] },
      { role: "user", content: [{ type: "input_text", text: "hi" }] },
    ]);
    expect(out).toContain("be brief");
    expect(out.endsWith("\n\nhi")).toBe(true);
  });
});

describe("describeModeSelectionFailure", () => {
  it("names the model and the error code, never selector text", () => {
    const msg = describeModeSelectionFailure("gemini-web-neon", "indicator_mismatch");
    expect(msg).toContain('"gemini-web-neon"');
    expect(msg).toContain("unsupported_control_for_provider");
    expect(msg).not.toMatch(/gem-menu|data-test-id/);
  });
});

// ─── selector-robust selection (fake page, no browser) ───────────────────────

import { deriveModeDescriptor, optionsToModels, selectGeminiUiMode, readModeOptions } from "../../open-sse/executors/gemini-web/modeSelection.js";

const ROWS = [
  { text: "Auto Adapts to your needs", title: "Auto", description: "Adapts to your needs", testId: "auto" },
  { text: "Everyday help 4 Hydrogen", title: "Everyday help", description: "4 Hydrogen", testId: "hydrogen" },
  { text: "Deeper analysis 4 Neon", title: "Deeper analysis", description: "4 Neon", testId: "neon" },
  { text: "Code & complex work 4 Carbon", title: "Code & complex work", description: "4 Carbon", testId: "upsell_MODE_CATEGORY_ULTRA" },
];

/**
 * Minimal Playwright-ish page: a visible mode button, one visible menu, the
 * given rows from evaluate(), and a label that follows the last click.
 */
function fakePage({ rows = ROWS, label = "Auto", checkedIndex = 0, clickChangesLabel = true } = {}) {
  const state = { label, checkedIndex, clicks: [], buttonClicks: [] };
  const locator = (selector) => {
    const api = {
      first: () => api,
      isVisible: async () => selector.includes("bard-mode-menu-button") || selector.includes("gem-mode-menu"),
      waitFor: async () => {},
      click: async () => { state.buttonClicks.push(selector); },
      getAttribute: async (name) => (name === "aria-label" ? `Open mode picker, currently ${state.label}` : null),
      innerText: async () => state.label,
      count: async () => rows.length,
      nth: (index) => ({
        click: async () => {
          const row = rows[index];
          state.clicks.push(row.text);
          // The real UI labels the trigger with the mode name from the row loadout line.
          if (clickChangesLabel) state.label = row.description.replace(/^4\s*/, "") || row.title;
        },
        getAttribute: async () => (index === state.checkedIndex ? "true" : "false"),
      }),
    };
    return api;
  };
  return {
    state,
    keyboard: { press: async () => {} },
    locator,
    // readModeOptions passes the item selector as the 2nd arg; the signed-out
    // probe passes none. Keeping them apart mirrors the real page, which answers
    // both questions from different DOM regions.
    evaluate: async (_fn, arg) => {
      if (arg) return rows.map((row, index) => ({ index, checked: index === state.checkedIndex, ...row }));
      return state.signedOut === true;
    },
  };
}

describe("selector-robust mode selection", () => {
  it("confirms without clicking when the requested mode is already active", async () => {
    const page = fakePage({ label: "Everyday help", checkedIndex: 1 });
    const result = await selectGeminiUiMode(page, GEMINI_WEB_MODEL_MODES["gemini-web-hydrogen"], 100);
    expect(result.confirmed).toBe(true);
    expect(page.state.clicks).toEqual([]);
  });

  it("clicks the row then reads the indicator back", async () => {
    const page = fakePage({ label: "Auto", checkedIndex: 0 });
    const result = await selectGeminiUiMode(page, GEMINI_WEB_MODEL_MODES["gemini-web-hydrogen"], 100);
    expect(page.state.clicks).toEqual(["Everyday help 4 Hydrogen"]);
    expect(result.confirmed).toBe(true);
  });

  it("fails closed with indicator_mismatch when the label never changes", async () => {
    const page = fakePage({ label: "Auto", clickChangesLabel: false });
    const result = await selectGeminiUiMode(page, GEMINI_WEB_MODEL_MODES["gemini-web-neon"], 100);
    expect(result).toMatchObject({ confirmed: false, reason: "indicator_mismatch" });
  });

  it("reports session_signed_out instead of a bogus indicator mismatch", async () => {
    // Live 2026-11-30: a signed-out session renders every mode row, but clicking
    // one never switches (the trigger stays "Auto"). The honest reason is the
    // session, not the indicator.
    const page = fakePage({ label: "Auto", clickChangesLabel: false });
    page.state.signedOut = true;
    const result = await selectGeminiUiMode(page, GEMINI_WEB_MODEL_MODES["gemini-web-hydrogen"], 100);
    expect(result).toMatchObject({ confirmed: false, reason: "session_signed_out" });
    expect(page.state.clicks).toEqual([]);
    expect(describeModeSelectionFailure("gemini-web-hydrogen", result.reason)).toMatch(/signed out/i);
  });

  it("never selects the Carbon upsell row", async () => {
    const page = fakePage({ label: "Auto" });
    const result = await selectGeminiUiMode(
      page,
      { id: "gemini-web-carbon", itemText: /Carbon|complex work/i, indicatorPattern: /Carbon/i },
      100
    );
    expect(result.confirmed).toBe(false);
    expect(page.state.clicks.every((click) => !click.includes("Carbon"))).toBe(true);
  });

  it("fails closed when the picker has no rows", async () => {
    const page = fakePage({ rows: [] });
    const { reason } = await readModeOptions(page, 50);
    expect(reason).toBe("control_not_found");
  });
});

describe("live catalog → model ids", () => {
  it("advertises picker rows with stable, resolvable ids (upsell rows dropped)", () => {
    const models = optionsToModels([...ROWS].map((row, index) => ({ index, checked: false, ...row })));
    // Canonical ids survive a Google rename: "Everyday help" IS hydrogen.
    expect(models.map((m) => m.id)).toEqual([
      "gemini-web-auto",
      "gemini-web-hydrogen",
      "gemini-web-neon",
    ]);
    for (const model of models) {
      const descriptor = resolveGeminiModelMode(model.id) ?? deriveModeDescriptor(model.id);
      expect(descriptor, model.id).not.toBeNull();
      const row = ROWS.find((r) => model.title === r.title);
      expect(descriptor.itemText.test(row.text), model.id).toBe(true);
    }
  });

  it("drops the sign-in action row that shares the picker menu", () => {
    // Live markup 2026-11-30: the menu also holds role=menuitem rows such as
    // "Sign in / Get more access" (testId mode-picker-sign-in-button) that are
    // actions, not modes.
    const rows = [
      { index: 0, isMode: true, checked: true, text: "Auto Adapts to your needs", title: "Auto", description: "Adapts to your needs" },
      { index: 1, isMode: false, checked: false, text: "Sign in Get more access", title: "Sign in", description: "Get more access" },
    ];
    expect(optionsToModels(rows).map((m) => m.id)).toEqual(["gemini-web-auto"]);
  });

  it("derives a matcher from the id for modes the static map has never heard of", () => {
    const descriptor = deriveModeDescriptor("gemini-web-deeper-analysis");
    expect(descriptor.itemText.test("Deeper analysis 4 Neon")).toBe(true);
    expect(descriptor.itemText.test("Everyday help 4 Hydrogen")).toBe(false);
    expect(deriveModeDescriptor("gpt-4o")).toBeNull();
  });
});

describe("clampGeminiPrompt", () => {
  const big = (n) => "rule line about behaviour and constraints. ".repeat(Math.ceil(n / 43)).slice(0, n);

  it("leaves a short prompt untouched", () => {
    const out = clampGeminiPrompt("hi");
    expect(out).toEqual({ prompt: "hi", truncated: false, droppedChars: 0 });
  });

  it("drops the over-limit middle but keeps the latest user message", () => {
    // The live failure was an 88,968-char system message: the request survived the cut
    // only if the latest block is preserved, otherwise the model asks what to work on.
    const prompt = buildGeminiPrompt([
      { role: "system", content: big(90000) },
      { role: "user", content: "Say ALPHA" },
      { role: "assistant", content: "ALPHA" },
      { role: "user", content: "Now say BETA" },
    ]);
    expect(prompt.length).toBeGreaterThan(GEMINI_PROMPT_CHAR_LIMIT);
    const out = clampGeminiPrompt(prompt);
    expect(out.truncated).toBe(true);
    expect(out.droppedChars).toBeGreaterThan(0);
    expect(out.prompt.length).toBeLessThanOrEqual(GEMINI_PROMPT_CHAR_LIMIT);
    expect(out.prompt).toContain("[Latest user message — answer this]\nNow say BETA");
    expect(out.prompt).toContain("[End of conversation so far");
  });

  it("closes the instructions block when the cut lands inside it", () => {
    // An unterminated [BEGIN SYSTEM INSTRUCTIONS] reads as an unfinished quotation.
    const prompt = buildGeminiPrompt([
      { role: "system", content: big(90000) },
      { role: "user", content: "Do the thing" },
    ]);
    const out = clampGeminiPrompt(prompt);
    expect(out.prompt).toContain("[BEGIN SYSTEM INSTRUCTIONS");
    expect(out.prompt).toContain("[END SYSTEM INSTRUCTIONS]");
    const endIdx = out.prompt.indexOf("[END SYSTEM INSTRUCTIONS]");
    const latestIdx = out.prompt.indexOf("[Latest user message");
    expect(latestIdx === -1 || endIdx < latestIdx).toBe(true);
  });

  it("appends the truncation notice so the model knows what it could not see", () => {
    const out = clampGeminiPrompt("x".repeat(GEMINI_PROMPT_CHAR_LIMIT + 500));
    expect(out.prompt).toMatch(/were truncated to fit the length limit/);
    expect(out.prompt.length).toBeLessThanOrEqual(GEMINI_PROMPT_CHAR_LIMIT);
  });

  it("keeps the closing instruction of a single-turn prompt", () => {
    // Live 2026-12-01: a 47k single-turn prompt kept only its head, so the trailing
    // "reply with only the marker" instruction vanished and the reply was garbage.
    const prompt = `${big(46000)}\n\nReply with only the marker string on the last line.`;
    const out = clampGeminiPrompt(prompt);
    expect(out.prompt).toMatch(/Reply with only the marker string on the last line\./);
    expect(out.prompt.length).toBeLessThanOrEqual(GEMINI_PROMPT_CHAR_LIMIT);
  });

  it("keeps the request when the flattened transcript alone exceeds the limit", () => {
    // A long multi-turn history can fill the limit by itself. Falling back to "no tail"
    // dropped the request along with the transcript — the failure this clamp prevents.
    const messages = [{ role: "system", content: "sys rules" }];
    for (let i = 0; i < 40; i += 1) {
      messages.push({ role: "user", content: `User: question ${i} ${big(400)}` });
      messages.push({ role: "assistant", content: `Assistant: answer ${i} ${big(400)}` });
    }
    messages.push({ role: "user", content: "FINAL REQUEST: fix bug" });
    const out = clampGeminiPrompt(buildGeminiPrompt(messages));
    expect(out.truncated).toBe(true);
    expect(out.prompt.length).toBeLessThanOrEqual(GEMINI_PROMPT_CHAR_LIMIT);
    expect(out.prompt).toContain("FINAL REQUEST: fix bug");
    expect(out.prompt).toContain("[Latest user message");
  });

  it("keeps the end of one oversized user message", () => {
    const prompt = `${"A".repeat(GEMINI_PROMPT_CHAR_LIMIT + 40000)} THEN: run the tests`;
    const out = clampGeminiPrompt(prompt);
    expect(out.prompt).toContain("THEN: run the tests");
    expect(out.prompt.length).toBeLessThanOrEqual(GEMINI_PROMPT_CHAR_LIMIT);
  });
});

describe("waitForGeminiReply first-token timeout", () => {
  const idlePage = (signedOut) => ({
    // READ_REPLY_STATE returns nothing rendered yet; the signed-out probe asks a
    // different question, so the two calls are told apart by their own source.
    evaluate: async (fn) => (String(fn).includes("ServiceLogin")
      ? signedOut
      : { count: 0, lastText: "", generating: false }),
  });

  it("names the signed-out shell without claiming a hard sign-out", async () => {
    // The page can render the signed-out shell AND still answer (measured 2026-12-01),
    // so the message must not tell the user to reconnect cookies as the fix.
    await expect(waitForGeminiReply({ page: idlePage(true), firstTokenMs: 0, timeoutMs: 5000 })).rejects.toThrow(/signed-out shell/i);
  });

  it("keeps the plain message when the session is signed in", async () => {
    const err = await waitForGeminiReply({ page: idlePage(false), firstTokenMs: 0, timeoutMs: 5000 }).catch((e) => e);
    expect(err.message).toBe("no first token from Gemini");
  });
});
