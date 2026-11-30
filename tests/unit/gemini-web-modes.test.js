/**
 * Unit tests for gemini-web mode catalog + prompt builder (no browser).
 * Run: npx vitest run tests/unit/gemini-web-modes.test.js
 */
import { describe, it, expect } from "vitest";
import { GEMINI_WEB_MODEL_MODES, resolveGeminiModelMode, describeModeSelectionFailure } from "../../open-sse/executors/gemini-web/modeSelection.js";
import providerDef from "../../open-sse/providers/registry/gemini-web.js";
import { buildGeminiPrompt } from "../../open-sse/executors/gemini-web.js";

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

  it("system + single user prepends a System: block", () => {
    expect(buildGeminiPrompt([
      { role: "system", content: "be brief" },
      { role: "user", content: "hi" },
    ])).toBe("System:\nbe brief\n\nhi");
  });

  it("multi-turn emits Previous conversation + Current user message", () => {
    const out = buildGeminiPrompt([
      { role: "user", content: "a" },
      { role: "assistant", content: "b" },
      { role: "user", content: "c" },
    ]);
    expect(out).toBe("Previous conversation:\nUser: a\n\nAssistant: b\n\nCurrent user message:\nc");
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
    evaluate: async () => rows.map((row, index) => ({ index, checked: index === state.checkedIndex, ...row })),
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

  it("derives a matcher from the id for modes the static map has never heard of", () => {
    const descriptor = deriveModeDescriptor("gemini-web-deeper-analysis");
    expect(descriptor.itemText.test("Deeper analysis 4 Neon")).toBe(true);
    expect(descriptor.itemText.test("Everyday help 4 Hydrogen")).toBe(false);
    expect(deriveModeDescriptor("gpt-4o")).toBeNull();
  });
});
