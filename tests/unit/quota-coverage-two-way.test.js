/**
 * Quota coverage two-way check (specs/006-quota-tracker-expansion, task T011).
 *
 * SC-001: every inventory id has exactly one resolved source, AND no resolved
 * provider id exists outside the inventory. This is the unit-level mirror of
 * scripts/quota-coverage-check.mjs so the guarantee is proven without a server.
 */
import { describe, it, expect } from "vitest";
import {
  resolveQuotaSource,
  getRegistryEntry,
  activeProviderIds,
  QUOTA_SOURCE,
} from "../../open-sse/services/quotaSources.js";
import { ACTIVE_PROVIDER_IDS, SUMMARY } from "../fixtures/quotaActiveInventory.js";

const VALID_SOURCES = new Set(Object.values(QUOTA_SOURCE));

describe("two-way coverage (SC-001)", () => {
  it("forward: every inventory id resolves to exactly one valid source", () => {
    for (const id of ACTIVE_PROVIDER_IDS) {
      const resolved = resolveQuotaSource(id);
      expect(VALID_SOURCES.has(resolved.source)).toBe(true);
      expect(resolved.provider).toBe(id);
      // exactly one — a second call is stable (no state leaking between calls)
      expect(resolveQuotaSource(id).source).toBe(resolved.source);
    }
  });

  it("reverse: no resolved provider id exists outside the inventory", () => {
    const inventory = new Set(ACTIVE_PROVIDER_IDS);
    const outside = activeProviderIds().filter((id) => !inventory.has(id));
    expect(outside).toEqual([]);
  });

  it("the live registry count equals the inventory snapshot", () => {
    expect(activeProviderIds()).toHaveLength(SUMMARY.active);
  });

  it("every inventory id actually has a registry entry", () => {
    const missing = ACTIVE_PROVIDER_IDS.filter((id) => !getRegistryEntry(id));
    expect(missing).toEqual([]);
  });

  it("unavailable is the exact complement of resolvable sources", () => {
    for (const id of ACTIVE_PROVIDER_IDS) {
      const { source } = resolveQuotaSource(id);
      const resolvable = source === QUOTA_SOURCE.ACCOUNT_QUOTA || source === QUOTA_SOURCE.RATE_LIMIT_HEADER;
      // An unavailable source must never be both resolvable and unavailable.
      expect(resolvable === false).toBe(source === QUOTA_SOURCE.UNAVAILABLE);
    }
  });
});
