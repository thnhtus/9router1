/**
 * Unit tests for src/i18n/format.js — locale-aware number/date formatting used
 * by the dashboard instead of hardcoded `toLocaleString()` calls.
 */
import { describe, it, expect, beforeEach } from "vitest";

import {
  setFormatLocale,
  getFormatLocale,
  formatNumber,
  formatCompactNumber,
  formatPercent,
  formatDate,
  formatDateTime,
  formatTime,
  formatRelativeTime,
} from "../../../src/i18n/format.js";

describe("format locale state", () => {
  beforeEach(() => setFormatLocale("en"));

  it("defaults to en", () => {
    expect(getFormatLocale()).toBe("en");
  });

  it("normalizes unsupported or aliased locales", () => {
    setFormatLocale("pt");
    expect(getFormatLocale()).toBe("pt-BR");
    setFormatLocale("zh");
    expect(getFormatLocale()).toBe("zh-CN");
    setFormatLocale("not-a-locale");
    expect(getFormatLocale()).toBe("en");
  });

  it("is case-insensitive", () => {
    setFormatLocale("ZH-cn");
    expect(getFormatLocale()).toBe("zh-CN");
  });
});

describe("formatNumber", () => {
  beforeEach(() => setFormatLocale("en"));

  it("groups thousands per locale", () => {
    expect(formatNumber(1234567)).toBe("1,234,567");
    setFormatLocale("vi");
    expect(formatNumber(1234567)).toBe("1.234.567");
    setFormatLocale("de");
    expect(formatNumber(1234567)).toBe("1.234.567");
  });

  it("accepts Intl.NumberFormat options", () => {
    expect(formatNumber(3.14159, { maximumFractionDigits: 2 })).toBe("3.14");
  });

  it("formats zero and negatives", () => {
    expect(formatNumber(0)).toBe("0");
    expect(formatNumber(-1500)).toBe("-1,500");
  });
});

describe("formatCompactNumber", () => {
  beforeEach(() => setFormatLocale("en"));

  it("compacts to K/M/B", () => {
    expect(formatCompactNumber(1500)).toBe("1.5K");
    expect(formatCompactNumber(2500000)).toBe("2.5M");
  });

  it("leaves small numbers alone", () => {
    expect(formatCompactNumber(42)).toBe("42");
  });
});

describe("formatPercent", () => {
  beforeEach(() => setFormatLocale("en"));

  it("formats a ratio as percent", () => {
    expect(formatPercent(0.256)).toBe("26%");
    expect(formatPercent(0.256, { maximumFractionDigits: 1 })).toBe("25.6%");
  });

  it("handles 0 and 1", () => {
    expect(formatPercent(0)).toBe("0%");
    expect(formatPercent(1)).toBe("100%");
  });
});

describe("formatDate / formatDateTime / formatTime", () => {
  const iso = "2026-12-08T13:45:00Z";

  beforeEach(() => setFormatLocale("en"));

  it("formats a date with the active locale", () => {
    expect(formatDate(iso)).toMatch(/12\/08\/2026|2026|\d{1,2}.*\d{1,2}.*2026/);
  });

  it("includes time in formatDateTime", () => {
    const out = formatDateTime(iso);
    expect(out).toMatch(/\d{1,2}:\d{2}/);
    expect(out).toContain("2026");
  });

  it("formats time only", () => {
    expect(formatTime(iso)).toMatch(/\d{1,2}:\d{2}/);
  });

  it("does not throw on invalid input", () => {
    expect(() => formatDate("not-a-date")).not.toThrow();
  });
});

describe("formatRelativeTime", () => {
  beforeEach(() => setFormatLocale("en"));

  it("formats past and future offsets", () => {
    const now = Date.now();
    const past = new Date(now - 5 * 60000);
    const future = new Date(now + 2 * 3600000);
    const pastOut = formatRelativeTime(past, now);
    const futureOut = formatRelativeTime(future, now);
    expect(pastOut).toContain("minute");
    expect(pastOut).toContain("ago");
    expect(futureOut).toContain("hour");
    expect(futureOut).toContain("in");
  });

  it("uses natural singular/plural", () => {
    const now = Date.now();
    const yesterday = new Date(now - 86400000);
    const tomorrow = new Date(now + 86400000);
    expect(formatRelativeTime(yesterday, now)).toBe("yesterday");
    expect(formatRelativeTime(tomorrow, now)).toBe("tomorrow");
  });

  it("works for other locales", () => {
    setFormatLocale("vi");
    const now = Date.now();
    const out = formatRelativeTime(new Date(now - 5 * 60000), now);
    expect(out).toBeTruthy();
    expect(out).not.toBe("5 minutes ago");
  });

  it("returns input when not a valid date", () => {
    expect(formatRelativeTime("soon")).toBe("soon");
  });
});
