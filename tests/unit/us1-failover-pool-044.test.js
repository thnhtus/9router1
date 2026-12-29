// Spec 044 / US1 + T011: failover-pool selection, cooldown/credential isolation and the
// shared-route breaker boundary. Pure accountFallback/model-lock units — no combo.js
// handleComboChat mock (the orchestration fall-through is covered by
// combo-empty-failover.test.js + combo-credit-fallback.test.js, and classification values
// by account-fallback-4xx.test.js). These lock the FreeLLM-derived lesson: a credential /
// quota rejection cools ONLY that account/worker; it must not open a shared provider/route
// breaker that takes healthy peers offline, and a request-scoped 4xx cools no credential.
import { describe, expect, it } from "vitest";
import {
  applyErrorState,
  resetAccountState,
  filterAvailableAccounts,
  isAccountUnavailable,
  getUnavailableUntil,
  getEarliestRateLimitedUntil,
  formatRetryAfter,
  buildModelLockUpdate,
  isModelLockActive,
  MODEL_LOCK_ALL,
  networkRouteKey,
  markRouteDown,
  isRouteDown,
  clearRouteDown,
  checkFallbackError,
} from "../../open-sse/services/accountFallback.js";
import { ERROR_KIND } from "../../open-sse/config/errorConfig.js";

const futureIso = (ms = 60_000) => new Date(Date.now() + ms).toISOString();
const pastIso = (ms = 60_000) => new Date(Date.now() - ms).toISOString();

// The pool the orchestration actually picks from: not in per-account cooldown, not
// excluded as already-tried this attempt, and not model-locked for the requested model.
function eligiblePool(accounts, model, excludeId = null) {
  return filterAvailableAccounts(accounts, excludeId).filter((a) => !isModelLockActive(a, model));
}

describe("US1 failover pool — cooldown / quota / credential workers are skipped (044 T011)", () => {
  it("skips an account whose cooldown is in the future and re-includes it after expiry", () => {
    const cooled = { id: "acct-cooled", rateLimitedUntil: futureIso(120_000) };
    const healthy = { id: "acct-ok" };
    expect(filterAvailableAccounts([cooled, healthy]).map((a) => a.id)).toEqual(["acct-ok"]);

    const expired = { id: "acct-cooled", rateLimitedUntil: pastIso(1_000) };
    expect(filterAvailableAccounts([expired, healthy]).map((a) => a.id).sort()).toEqual([
      "acct-cooled",
      "acct-ok",
    ]);
    expect(isAccountUnavailable(futureIso())).toBe(true);
    expect(isAccountUnavailable(pastIso())).toBe(false);
    expect(isAccountUnavailable(null)).toBe(false);
  });

  it("excludes the already-tried account id so an attempt is never re-picked in the same loop", () => {
    const accounts = [{ id: "a" }, { id: "b" }, { id: "c" }];
    expect(filterAvailableAccounts(accounts, "a").map((x) => x.id).sort()).toEqual(["b", "c"]);
    // Once every candidate is tried or cooled, the pool is empty -> orchestration returns
    // the exhausted terminal (bounded, no infinite retry); see combo-empty-failover tests.
    const allTried = ["a", "b", "c"].reduce(
      (pool, id) => filterAvailableAccounts(pool, id),
      accounts,
    );
    expect(allTried).toEqual([]);
  });

  it("composes per-account cooldown with per-model locks (route-down / deprecated worker skip)", () => {
    const model = "gpt-4o";
    const lockedConn = { id: "locked", ...buildModelLockUpdate(model, 30 * 60_000) };
    const cooledConn = { id: "cooled", rateLimitedUntil: futureIso(60_000) };
    const healthyConn = { id: "healthy" };
    const accounts = [lockedConn, cooledConn, healthyConn];

    // Model-locked and rate-limited workers are both absent from the eligible pool.
    expect(eligiblePool(accounts, model).map((a) => a.id)).toEqual(["healthy"]);
    // A model lock is scoped to that model: the locked worker can still serve another model
    // unless it carries the account-wide lock.
    expect(isModelLockActive(lockedConn, "some-other-model")).toBe(false);

    // Account-wide lock (model=null) locks every model: stored under the special
    // MODEL_LOCK_ALL field and consulted via the `|| connection[MODEL_LOCK_ALL]` fallback.
    const allLocked = { id: "all-locked", ...buildModelLockUpdate(null, 60_000) };
    expect(allLocked[MODEL_LOCK_ALL]).toBeTruthy();
    expect(isModelLockActive(allLocked, model)).toBe(true);
    expect(isModelLockActive(allLocked, "any-other-model")).toBe(true);
    expect(eligiblePool([allLocked, healthyConn], model).map((a) => a.id)).toEqual(["healthy"]);

    // Expired locks do not exclude.
    const expiredLock = { id: "old-lock", ...buildModelLockUpdate(model, -1_000) };
    expect(isModelLockActive(expiredLock, model)).toBe(false);
    expect(eligiblePool([expiredLock], model).map((a) => a.id)).toEqual(["old-lock"]);
  });

  it("surfaces the earliest retry-after / reset guidance across cooled accounts", () => {
    const slow = { id: "slow", rateLimitedUntil: futureIso(120_000) };
    const soon = { id: "soon", rateLimitedUntil: futureIso(30_000) };
    const earliest = getEarliestRateLimitedUntil([slow, soon]);
    expect(earliest).toBeTruthy();
    expect(new Date(earliest).getTime()).toBeLessThanOrEqual(new Date(slow.rateLimitedUntil).getTime());
    expect(formatRetryAfter(earliest)).toMatch(/reset after/);
    expect(getEarliestRateLimitedUntil([{ id: "none" }])).toBeNull();
    expect(getUnavailableUntil(0)).toBeTruthy();
  });
});

describe("US1 credential isolation — account cooldown is NOT a shared route breaker (044 / FreeLLM P0#2)", () => {
  it("cools a credential/quota rejection on the single account with backoff and an unavailable until", () => {
    const auth = applyErrorState({ id: "k-auth", backoffLevel: 0 }, 401, "Invalid API key provided");
    expect(auth.rateLimitedUntil).toBeTruthy();
    expect(new Date(auth.rateLimitedUntil).getTime()).toBeGreaterThan(Date.now());
    expect(auth.status).toBe("error");
    expect(auth.lastError.status).toBe(401);
    expect(checkFallbackError(401, "Invalid API key").kind).toBe(ERROR_KIND.CREDENTIAL);

    const quota = applyErrorState({ id: "k-quota", backoffLevel: 0 }, 429, "rate limit reached");
    expect(quota.rateLimitedUntil).toBeTruthy();
    expect(quota.backoffLevel).toBe(1);
    expect(quota.lastError.status).toBe(429);
  });

  it("does NOT cool or remove a healthy credential for a request-scoped 4xx (context/validation)", () => {
    const before = { id: "k-ok", backoffLevel: 0 };
    const after = applyErrorState(
      before,
      400,
      "This model's maximum context length is 1048576 tokens; requested 1186139",
    );
    // cooldownMs = 0 for request-scoped errors -> no rateLimitedUntil, account stays eligible.
    expect(after.rateLimitedUntil).toBeNull();
    expect(checkFallbackError(400, "maximum context length exceeded").kind).toBe(ERROR_KIND.REQUEST);
    expect(eligiblePool([after], "m")).toEqual([after]);
  });

  it("keeps the shared transport-route breaker separate from per-credential health", () => {
    const route = networkRouteKey("openai", {});
    clearRouteDown(route);
    expect(isRouteDown(route)).toBe(false);

    // A credential rejection records an account cooldown but must NOT mark the shared
    // provider/egress route down (that would take every account on the route offline).
    applyErrorState({ id: "k1", backoffLevel: 0 }, 403, "authentication failed: token expired");
    expect(isRouteDown(route)).toBe(false);

    // Only explicit transport/network detection opens the route breaker.
    markRouteDown(route, 60_000);
    expect(isRouteDown(route)).toBe(true);
    clearRouteDown(route);
    expect(isRouteDown(route)).toBe(false);
  });

  it("recovers an account after a successful turn (clears cooldown/backoff/error)", () => {
    const cooled = applyErrorState({ id: "k-rec", backoffLevel: 2 }, 429, "rate limit");
    expect(cooled.rateLimitedUntil).toBeTruthy();
    const reset = resetAccountState(cooled);
    expect(reset.rateLimitedUntil).toBeNull();
    expect(reset.backoffLevel).toBe(0);
    expect(reset.lastError).toBeNull();
    expect(reset.status).toBe("active");
    expect(eligiblePool([reset], "m").map((a) => a.id)).toEqual(["k-rec"]);
  });
});
