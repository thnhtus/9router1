/**
 * Unit tests for src/i18n/rtl.js — locale-aware direction helpers.
 */
import { describe, it, expect } from "vitest";

import {
  isRTL,
  getDir,
  toDirection,
  dirAttrs,
  setDocumentDirection,
} from "../../../src/i18n/rtl.js";

const rtlLocales = ["ar", "ar-SA", "he", "he-IL", "fa", "fa-IR", "fa-AF"];
const ltrLocales = [
  "en",
  "vi",
  "ja",
  "zh-CN",
  "de",
  "pt-BR",
  "es",
  "id",
  "ms",
  "fr",
  "th",
  "ko",
];

describe("isRTL", () => {
  it("returns true only for RTL locales", () => {
    for (const loc of rtlLocales) expect(isRTL(loc)).toBe(true);
    for (const loc of ltrLocales) expect(isRTL(loc)).toBe(false);
  });

  it("normalizes aliases and case", () => {
    expect(isRTL("AR")).toBe(true);
    expect(isRTL("he")).toBe(true);
    expect(isRTL("en-US")).toBe(false);
  });

  it("is false for null/unknown", () => {
    expect(isRTL(null)).toBe(false);
    expect(isRTL(undefined)).toBe(false);
    expect(isRTL("")).toBe(false);
  });
});

describe("getDir", () => {
  it("maps locale to direction", () => {
    expect(getDir("ar")).toBe("rtl");
    expect(getDir("he-IL")).toBe("rtl");
    expect(getDir("fa")).toBe("rtl");
    expect(getDir("en")).toBe("ltr");
    expect(getDir("vi")).toBe("ltr");
  });

  it("falls back to ltr for unknown", () => {
    expect(getDir("")).toBe("ltr");
    expect(getDir("zz")).toBe("ltr");
  });
});

describe("toDirection", () => {
  it("returns a valid direction for a locale", () => {
    expect(toDirection("ar")).toBe("rtl");
    expect(toDirection("de")).toBe("ltr");
  });

  it("passes through valid direction values", () => {
    expect(toDirection("rtl")).toBe("rtl");
    expect(toDirection("ltr")).toBe("ltr");
  });

  it("defaults to ltr for anything else", () => {
    expect(toDirection("auto")).toBe("ltr");
    expect(toDirection(null)).toBe("ltr");
    expect(toDirection(42)).toBe("ltr");
  });
});

describe("dirAttrs", () => {
  it("returns matching dir and lang", () => {
    expect(dirAttrs("ar")).toEqual({ dir: "rtl", lang: "ar" });
    expect(dirAttrs("vi")).toEqual({ dir: "ltr", lang: "vi" });
  });

  it("falls back to ltr", () => {
    expect(dirAttrs()).toEqual({ dir: "ltr", lang: "en" });
    expect(dirAttrs("xx")).toEqual({ dir: "ltr", lang: "xx" });
  });
});

describe("setDocumentDirection", () => {
  // Minimal document stub: setDocumentDirection must be SSR-safe when the
  // document is absent, and update <html> when it exists.
  function installStub() {
    global.document = { documentElement: {} };
    return global.document;
  }

  it("sets dir and lang on the document element", () => {
    const doc = installStub();
    setDocumentDirection("ar");
    expect(doc.documentElement.dir).toBe("rtl");
    expect(doc.documentElement.lang).toBe("ar");
    setDocumentDirection("vi");
    expect(doc.documentElement.dir).toBe("ltr");
    expect(doc.documentElement.lang).toBe("vi");
    delete global.document;
  });

  it("is a no-op when the document is absent", () => {
    delete global.document;
    expect(() => setDocumentDirection("ar")).not.toThrow();
  });
});
