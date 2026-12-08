/**
 * Unit tests for scripts/i18n/extract.mjs — the canonical-key extractor that
 * both the audit and the translation job depend on.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  isTranslatableText,
  isNonLocalizable,
  toPlaceholderTemplate,
  extractStrings,
  TRANSLATABLE_ATTRIBUTES,
} from "../../../scripts/i18n/extract.mjs";

describe("TRANSLATABLE_ATTRIBUTES", () => {
  it("covers the user-visible attribute surface", () => {
    expect(TRANSLATABLE_ATTRIBUTES).toEqual(
      expect.arrayContaining([
        "placeholder",
        "title",
        "aria-label",
        "alt",
        "aria-placeholder",
        "aria-description",
      ]),
    );
  });
});

describe("isTranslatableText", () => {
  it("accepts plain UI copy", () => {
    expect(isTranslatableText("Add Connection")).toBe(true);
    expect(isTranslatableText("What's new?")).toBe(true);
    expect(isTranslatableText("Logged in as {email}")).toBe(true);
    expect(isTranslatableText("Chat Completions")).toBe(true);
  });

  it("rejects empty and whitespace-only strings", () => {
    expect(isTranslatableText("")).toBe(false);
    expect(isTranslatableText("   ")).toBe(false);
    expect(isTranslatableText("\n")).toBe(false);
  });

  it("rejects strings without two consecutive letters", () => {
    expect(isTranslatableText("123")).toBe(false);
    expect(isTranslatableText("...")).toBe(false);
    expect(isTranslatableText("— · (")).toBe(false);
    expect(isTranslatableText("+1")).toBe(false);
  });

  it("rejects very long strings (they are prose blobs, not labels)", () => {
    expect(isTranslatableText("a".repeat(161))).toBe(false);
  });

  it("rejects URLs, paths and data shapes", () => {
    expect(isTranslatableText("http://localhost:20128/v1")).toBe(false);
    expect(isTranslatableText("//cdn.example.com/x.png")).toBe(false);
    expect(isTranslatableText("/dashboard/providers")).toBe(false);
    expect(isTranslatableText("CACHE_TTL=3600")).toBe(false);
    expect(isTranslatableText("src/**/*.js")).toBe(false);
    expect(isTranslatableText("{{baseUrl}}")).toBe(false);
  });

  it("rejects escaped-literal leakage", () => {
    expect(isTranslatableText("line one\\nline two")).toBe(false);
    expect(isTranslatableText("tab\\there")).toBe(false);
    expect(isTranslatableText("\\u2014")).toBe(false);
  });

  it("rejects JSX ternary / expression fragments", () => {
    expect(isTranslatableText(") : !headroomLocalUrl ? (")).toBe(false);
    expect(isTranslatableText("a ? b : c")).toBe(false);
    expect(isTranslatableText("value ?? fallback")).toBe(false);
    expect(isTranslatableText("obj?.field")).toBe(false);
    expect(isTranslatableText("count && label")).toBe(false);
    expect(isTranslatableText("setX(true)")).toBe(false);
  });

  it("rejects code keywords and call syntax", () => {
    expect(isTranslatableText("return value")).toBe(false);
    expect(isTranslatableText("await load()")).toBe(false);
    expect(isTranslatableText("obj.method()")).toBe(false);
    expect(isTranslatableText("className=x")).toBe(false);
  });

  it("rejects text starting with a closing marker", () => {
    expect(isTranslatableText(") trailing")).toBe(false);
    expect(isTranslatableText("} trailing")).toBe(false);
    expect(isTranslatableText(", trailing")).toBe(false);
    expect(isTranslatableText("; trailing")).toBe(false);
  });

  it("rejects unbalanced interpolation braces", () => {
    expect(isTranslatableText("{open only")).toBe(false);
    expect(isTranslatableText("{a}{b}{c}")).toBe(false);
  });

  it("accepts balanced interpolation with up to two placeholders", () => {
    expect(isTranslatableText("{count} items")).toBe(true);
    expect(isTranslatableText("{a} of {b}")).toBe(true);
  });

  it("rejects file names and html entities used as glyphs", () => {
    expect(isTranslatableText("RuntimeI18nProvider.js")).toBe(false);
    expect(isTranslatableText("&gt;")).toBe(false);
  });
});

describe("isNonLocalizable", () => {
  it("keeps multi-word prose localizable", () => {
    expect(isNonLocalizable("Add Connection")).toBe(false);
    expect(isNonLocalizable("What's new?")).toBe(false);
    expect(isNonLocalizable("Chat Completions")).toBe(false);
    expect(isNonLocalizable("Sign in with {provider}")).toBe(false);
  });

  it("excludes product/model identifiers and data shapes", () => {
    expect(isNonLocalizable("9Router")).toBe(true);
    expect(isNonLocalizable("gpt-4o")).toBe(true);
    expect(isNonLocalizable("claude-sonnet-4.6")).toBe(true);
    expect(isNonLocalizable("nvidia/llama-3.1-nemotron")).toBe(true);
    expect(isNonLocalizable("anthropic/claude-3-opus")).toBe(true);
    expect(isNonLocalizable("sk-xxxxxxxxxxxx")).toBe(true);
    expect(isNonLocalizable("name|apiKey")).toBe(true);
    expect(isNonLocalizable("Loading...")).toBe(true);
    expect(isNonLocalizable("CACHE_TTL")).toBe(true);
    expect(isNonLocalizable("mcpServers")).toBe(true);
    expect(isNonLocalizable("BaseURL")).toBe(true);
    expect(isNonLocalizable("%APPDATA%/9router/db")).toBe(true);
  });

  it("excludes acronym-only tokens and flag prefixes", () => {
    expect(isNonLocalizable("MCP")).toBe(true);
    expect(isNonLocalizable("JSON")).toBe(true);
    expect(isNonLocalizable("!exclude")).toBe(true);
    expect(isNonLocalizable("+Browse")).toBe(true);
  });

  it("keeps lowercase single words (real labels) localizable", () => {
    expect(isNonLocalizable("provider")).toBe(false);
    expect(isNonLocalizable("Retry")).toBe(false);
    expect(isNonLocalizable("Cancel")).toBe(false);
  });

  it("excludes empty and letter-less strings", () => {
    expect(isNonLocalizable("")).toBe(true);
    expect(isNonLocalizable("123")).toBe(true);
    expect(isNonLocalizable("—")).toBe(true);
  });
});

describe("toPlaceholderTemplate", () => {
  it("folds digits into {n} so count variants share one template", () => {
    expect(toPlaceholderTemplate("3 requests")).toBe("{n} requests");
    expect(toPlaceholderTemplate("1 retry in 42s")).toBe("{n} retry in {n}s");
    expect(toPlaceholderTemplate("No digits here")).toBe("No digits here");
  });
});

describe("extractStrings", () => {
  let root;

  beforeAll(() => {
    root = mkdtempSync(join(tmpdir(), "i18n-extract-"));
    mkdirSync(join(root, "screens", "providers"), { recursive: true });
    mkdirSync(join(root, "flat"), { recursive: true });

    writeFileSync(
      join(root, "screens", "providers", "ProvidersPage.js"),
      `
      export default function Page() {
        return (
          <div title="Providers list">
            <h1>Add Connection</h1>
            <input placeholder="Search providers" />
            <span>{t("Save changes")}</span>
            <code>{` + "`const x = 1;`" + `}</code>
            <span>https://example.com/x</span>
          </div>
        );
      }
      `,
    );

    writeFileSync(
      join(root, "flat", "Landing.js"),
      `
      export default function Landing() {
        return (
          <div>
            <h1>Route any model</h1>
            <p aria-label="Hero section">One API for every provider.</p>
          </div>
        );
      }
      `,
    );
  });

  afterAll(() => {
    if (root) rmSync(root, { recursive: true, force: true });
  });

  it("groups hits by screen folder and by file", () => {
    const { byScreen, byFile } = extractStrings({
      repoRoot: root,
      dirs: [
        { path: "screens", label: "screens" },
        { path: "flat", label: "flat", flat: true },
      ],
    });

    expect(byScreen.providers).toEqual(
      expect.arrayContaining(["Add Connection", "Search providers", "Save changes", "Providers list"]),
    );
    expect(byScreen.flat).toEqual(
      expect.arrayContaining(["Route any model", "One API for every provider.", "Hero section"]),
    );
    expect(Object.keys(byFile).sort()).toEqual(["flat/Landing.js", "screens/providers/ProvidersPage.js"]);
  });

  it("drops code, URLs and glyph-only attributes", () => {
    const { all } = extractStrings({
      repoRoot: root,
      dirs: [{ path: "screens", label: "screens" }],
    });
    expect(all.some((s) => s.includes("const x"))).toBe(false);
    expect(all.some((s) => s.includes("example.com"))).toBe(false);
  });

  it("returns localizable as a subset of all", () => {
    const { all, localizable } = extractStrings({
      repoRoot: root,
      dirs: [{ path: "screens", label: "screens" }],
    });
    expect(all.length).toBeGreaterThan(0);
    expect(localizable.length).toBeGreaterThan(0);
    for (const key of localizable) expect(all).toContain(key);
  });

  it("is deterministic across runs", () => {
    const dirs = [{ path: "flat", label: "flat", flat: true }];
    const a = extractStrings({ repoRoot: root, dirs });
    const b = extractStrings({ repoRoot: root, dirs });
    expect(a.all).toEqual(b.all);
    expect(a.localizable).toEqual(b.localizable);
  });
});
