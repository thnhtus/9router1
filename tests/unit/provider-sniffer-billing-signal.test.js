import { describe, it, expect } from "vitest";
import { detectBillingSignal, billingHeuristic } from "../../src/lib/provider-sniffer/htmlEvidence.js";

describe("provider-sniffer detectBillingSignal", () => {
  it("treats negated card mentions as non-affirmative no-card", () => {
    expect(detectBillingSignal("You don't need to add a credit card to start.").signal).toBe("no-card");
    expect(detectBillingSignal("Free tier, no credit card required.").signal).toBe("no-card");
    expect(detectBillingSignal("Use the API without a payment method.").signal).toBe("no-card");
  });

  it("does not force affirmative-card on FAQ questions or nav labels", () => {
    expect(detectBillingSignal("Do I need to add a credit card? No, the free tier does not require a credit card.").signal).toBe("no-card");
    expect(detectBillingSignal("Payment method").signal).toBe("unknown");
  });

  it("flags affirmative API billing including mixed playground/API sentences", () => {
    expect(detectBillingSignal("Add a credit card to start using the API.").signal).toBe("affirmative-card");
    const mixed = detectBillingSignal("No credit card for the playground, but add a payment method for API keys.");
    expect(mixed.signal).toBe("affirmative-card");
    expect(mixed.billingStatement).toMatch(/payment method/i);
  });

  it("keeps legacy billingHeuristic behavior intact", () => {
    expect(billingHeuristic("No credit card for the playground, but add a payment method for API keys")).toBe("no");
    expect(billingHeuristic("Start free, no credit card required")).toBe("yes");
    expect(billingHeuristic("Fast inference")).toBe("unknown");
  });
});
