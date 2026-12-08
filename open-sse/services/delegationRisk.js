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

const DESTRUCTIVE_EXEC_PATTERN = /\b(drop\s+table|drop\s+column|alter\s+table|truncate|production\s+db|production\s+database|rm\s+-rf|force\s+push|git\s+reset\s+--hard)\b/i;

const MUTATING_INTENT_PATTERN = /(?:^|\b)(modify|edit|write|create|delete|remove|update|implement|refactor|fix|migrate|run|execute|deploy|apply|add|change|build|patch)(?=\b|$)|(?<![\p{L}])(sửa|chỉnh\s*sửa|thêm|xóa|xoá|chạy|triển\s*khai|cập\s*nhật|viết|tạo|di\s*trú)(?![\p{L}])/iu;

const READ_ONLY_INTENT_PATTERN = /(?:^|\b)(explain|what|why|how|when|where|which|who|status|plan|review|check|audit|list|show|describe|summarize|inspect|compare|read|analyze|analyse)(?=\b|$)|(?<![\p{L}])(là\s*gì|thế\s*nào|như\s*thế\s*nào|còn\s*gì|chưa\s*làm|kiểm\s*tra|giải\s*thích|xem|tóm\s*tắt|liệt\s*kê|đọc|phân\s*tích|tại\s*sao|ở\s*đâu)(?![\p{L}])|\?/iu;

/**
 * Assess task reversibility, blast radius, and architectural judgment risk.
 * Returns { risk: "low"|"medium"|"high", minLevel: 1|2|3|4, intent?: "read-only"|"write", reasons: string[] }.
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

    const hasDestructive = DESTRUCTIVE_EXEC_PATTERN.test(text);
    const hasMutating = MUTATING_INTENT_PATTERN.test(text);
    const hasReadOnly = READ_ONLY_INTENT_PATTERN.test(text);
    const isPureReadOnly = !hasDestructive && !hasMutating && hasReadOnly;
    const intent = isPureReadOnly ? "read-only" : "write";

    if (reasons.length > 0) {
      if (isPureReadOnly) {
        return {
          risk: "medium",
          minLevel: 2,
          intent: "read-only",
          reasons: reasons.map((r) => `${r}:read-only`),
        };
      }
      return { risk: "high", minLevel, intent: "write", reasons };
    }

    if (MEDIUM_RISK_PATTERN.test(text)) {
      return {
        risk: "medium",
        minLevel: 2,
        intent,
        reasons: [isPureReadOnly ? "broad-blast-radius:read-only" : "broad-blast-radius"],
      };
    }

    return { risk: "low", minLevel: 1, intent, reasons: [] };
  } catch {
    return { risk: "low", minLevel: 1, reasons: [] };
  }
}
