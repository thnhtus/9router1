// Pure, fail-open risk scorer for delegation-aware routing triage.
// Engine-only module (open-sse/): MUST NOT import anything from src/.

const HIGH_RISK_RULES = [
  {
    id: "auth-security",
    minLevel: 3,
    pattern: /\b(auth|authentication|authorization|oauth2?|jwt|rbac|acl|session cookie|password|credential|ssrf|csrf|xss|encryption|compliance|pii|gdpr|hipaa)\b/i,
  },
  {
    id: "payment-billing",
    minLevel: 4,
    pattern: /\b(payment|billing|stripe|checkout|invoice|refund|ledger|tax|payout|transaction)\b/i,
  },
  {
    id: "irreversible-migration",
    minLevel: 4,
    pattern: /\b(migration|migrate|drop\s+table|drop\s+column|alter\s+table|truncate|production\s+db|production\s+database|irreversible|irrevocable|schema\s+change|data\s+backfill)\b/i,
  },
];

const MEDIUM_RISK_PATTERN = /\b(middleware|refactor|architecture|multi-file|shared\s+interface|rate\s+limit|webhook|concurrent|race\s+condition)\b/i;

/**
 * Assess task reversibility, blast radius, and architectural judgment risk.
 * Returns { risk: "low"|"medium"|"high", minLevel: 1|2|3|4, reasons: string[] }.
 */
export function assessDelegationRisk(text) {
  try {
    if (typeof text !== "string" || !text.trim()) {
      return { risk: "low", minLevel: 1, reasons: [] };
    }
    const reasons = [];
    let minLevel = 1;

    for (const rule of HIGH_RISK_RULES) {
      if (rule.pattern.test(text)) {
        reasons.push(rule.id);
        if (rule.minLevel > minLevel) minLevel = rule.minLevel;
      }
    }

    if (reasons.length > 0) {
      return { risk: "high", minLevel, reasons };
    }

    if (MEDIUM_RISK_PATTERN.test(text)) {
      return { risk: "medium", minLevel: 2, reasons: ["broad-blast-radius"] };
    }

    return { risk: "low", minLevel: 1, reasons: [] };
  } catch {
    return { risk: "low", minLevel: 1, reasons: [] };
  }
}
