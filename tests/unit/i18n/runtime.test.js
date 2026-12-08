/**
 * Unit tests for src/i18n/runtime.js — the runtime translator engine.
 *
 * The engine matches rendered English text against a flat dictionary, so the
 * tests exercise: exact lookups, whitespace preservation, ICU-subset
 * interpolation, template matching against runtime values, idempotency, and
 * the test hook that swaps the dictionary without a network fetch.
 */
import { describe, it, expect, beforeEach } from "vitest";

import {
  __setTranslationMapForTests,
  interpolate,
  translate,
  t,
  getCurrentLocale,
  onLocaleChange,
  TRANSLATABLE_ATTRIBUTES,
} from "../../../src/i18n/runtime.js";

const DICT = {
  "Add Connection": "Thêm kết nối",
  "Sign in": "Đăng nhập",
  "Providers": "Nhà cung cấp",
  "Active for {email}": "Đang hoạt động cho {email}",
  "{count} requests": "{count} yêu cầu",
  "{count, plural, one {# item} other {# items}}": "{count, plural, one {# mục} other {# mục}}",
  "{gender, select, male {He} female {She} other {They}}": "{gender, select, male {Anh ấy} female {Cô ấy} other {Họ}}",
  "Updated {time}": "Cập nhật {time}",
};

describe("interpolate", () => {
  it("returns non-string templates untouched", () => {
    expect(interpolate(null)).toBe(null);
    expect(interpolate(42)).toBe(42);
  });

  it("returns templates without braces unchanged", () => {
    expect(interpolate("No params here", { a: 1 })).toBe("No params here");
  });

  it("substitutes simple named placeholders", () => {
    expect(interpolate("Hello {name}", { name: "Tu" })).toBe("Hello Tu");
    expect(interpolate("Active for {email}", { email: "a@b.c" })).toBe("Active for a@b.c");
  });

  it("keeps unknown placeholders verbatim", () => {
    expect(interpolate("Hello {name}", {})).toBe("Hello {name}");
    expect(interpolate("Hello {name}", { other: 1 })).toBe("Hello {name}");
  });

  it("formats {n, number} with the active locale's grouping", () => {
    expect(interpolate("{n, number} users", { n: 1234567 }, "en")).toBe("1,234,567 users");
    expect(interpolate("{n, number} users", { n: 1234567 }, "vi")).toBe("1.234.567 users");
  });

  it("falls back to the raw value for non-finite numbers", () => {
    expect(interpolate("{n, number}", { n: "abc" }, "en")).toBe("abc");
  });

  it("selects the right plural branch and substitutes #", () => {
    const template = "{count, plural, one {# item} other {# items}}";
    expect(interpolate(template, { count: 1 }, "en")).toBe("1 item");
    expect(interpolate(template, { count: 5 }, "en")).toBe("5 items");
    expect(interpolate(template, { count: 0 }, "en")).toBe("0 items");
  });

  it("selects the right select branch", () => {
    const template = "{gender, select, male {He} female {She} other {They}}";
    expect(interpolate(template, { gender: "male" }, "en")).toBe("He");
    expect(interpolate(template, { gender: "female" }, "en")).toBe("She");
    expect(interpolate(template, { gender: "x" }, "en")).toBe("They");
  });

  it("handles nested placeholders inside plural branches", () => {
    const template = "{count, plural, one {# of {total}} other {# of {total}}}";
    expect(interpolate(template, { count: 2, total: 10 }, "en")).toBe("2 of 10");
  });

  it("leaves an unclosed brace untouched", () => {
    expect(interpolate("Hello {name", { name: "x" })).toBe("Hello {name");
  });

  it("never throws on malformed ICU", () => {
    expect(() => interpolate("{count, plural, ", { count: 1 }, "en")).not.toThrow();
  });
});

describe("translate", () => {
  beforeEach(() => {
    __setTranslationMapForTests(DICT, "vi");
  });

  it("looks up an exact dictionary hit", () => {
    expect(translate("Add Connection")).toBe("Thêm kết nối");
    expect(translate("Sign in")).toBe("Đăng nhập");
  });

  it("returns the input unchanged on a miss", () => {
    expect(translate("Some untranslated label")).toBe("Some untranslated label");
  });

  it("returns non-strings untouched", () => {
    expect(translate(null)).toBe(null);
    expect(translate(undefined)).toBe(undefined);
    expect(translate(12)).toBe(12);
  });

  it("preserves surrounding whitespace on a hit", () => {
    expect(translate(" Add Connection ")).toBe(" Thêm kết nối ");
    expect(translate("\nSign in\t")).toBe("\nĐăng nhập\t");
  });

  it("returns the input for whitespace-only strings", () => {
    expect(translate("   ")).toBe("   ");
  });

  it("translates with explicit params for ICU keys", () => {
    expect(
      translate("{count, plural, one {# item} other {# items}}", { count: 3 }),
    ).toBe("3 mục");
  });

  it("interpolates params into a plain dictionary hit", () => {
    expect(translate("Active for {email}", { email: "a@b.c" })).toBe("Đang hoạt động cho a@b.c");
  });

  it("matches runtime-rendered values against a template key", () => {
    // The DOM only ever sees "42 requests"; the dictionary key is "{count} requests".
    expect(translate("42 requests")).toBe("42 yêu cầu");
    expect(translate("1 requests")).toBe("1 yêu cầu");
  });

  it("does not match templated keys containing markup-ish text", () => {
    __setTranslationMapForTests({ "{name} <b>": "{name} X" }, "vi");
    expect(translate("<b> hi <b>")).toBe("<b> hi <b>");
  });

  it("t() is an alias of translate()", () => {
    expect(t("Add Connection")).toBe("Thêm kết nối");
  });

  it("returns English unchanged while the active locale is en", () => {
    __setTranslationMapForTests(DICT, "en");
    expect(translate("Add Connection")).toBe("Add Connection");
    // Caller-supplied params still interpolate so en templates keep working.
    expect(translate("Active for {email}", { email: "a@b.c" })).toBe("Active for a@b.c");
  });

  it("switches dictionaries without leaking state between locales", () => {
    __setTranslationMapForTests(DICT, "vi");
    expect(translate("Providers")).toBe("Nhà cung cấp");
    __setTranslationMapForTests({ Providers: "Providers (zh)" }, "zh-CN");
    expect(translate("Providers")).toBe("Providers (zh)");
    expect(getCurrentLocale()).toBe("zh-CN");
  });

  it("is idempotent for already-translated text", () => {
    const once = translate("Add Connection");
    expect(translate(once)).toBe(once);
  });
});

describe("onLocaleChange", () => {
  it("registers and unregisters callbacks", () => {
    const calls = [];
    const off = onLocaleChange(() => calls.push(1));
    expect(typeof off).toBe("function");
    off();
    expect(calls).toHaveLength(0);
  });

  it("does not throw for an unknown callback", () => {
    expect(() => onLocaleChange(() => {} )()).not.toThrow();
  });
});

describe("TRANSLATABLE_ATTRIBUTES", () => {
  it("covers placeholder/title/aria/alt", () => {
    expect(TRANSLATABLE_ATTRIBUTES).toEqual(
      expect.arrayContaining(["placeholder", "title", "aria-label", "alt"]),
    );
    // className/style/type must never be translated.
    expect(TRANSLATABLE_ATTRIBUTES).not.toContain("className");
    expect(TRANSLATABLE_ATTRIBUTES).not.toContain("value");
  });
});
