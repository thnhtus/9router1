// Shared secret redaction for delegation contracts, workspace diffs, state reports, and alerts.
import { redactSecretsInText } from "../mcp/secretStore.js";

const SECRET_PATTERNS = [
  // Bearer tokens
  /\b(Bearer\s+)[A-Za-z0-9._~+/-]{16,}=*/gi,
  // Common provider/platform API keys (OpenAI, Anthropic, GitHub, Slack, AWS, Stripe)
  /\b(sk-[A-Za-z0-9_-]{16,}|gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|AKIA[0-9A-Z]{16}|xox[baprs]-[A-Za-z0-9-]{10,}|rk_live_[A-Za-z0-9]{16,}|pk_live_[A-Za-z0-9]{16,})/g,
  // PEM private keys
  /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g,
  // .env style secret assignments (KEY=value)
  /\b([A-Z0-9_]*(?:API_KEY|SECRET|TOKEN|PASSWORD|PRIVATE_KEY|ACCESS_KEY|AUTH_KEY)[A-Z0-9_]*)\s*=\s*(?:"([^"\n]{4,})"|'([^'\n]{4,})'|([^\s"'\n]{4,}))/gi,
];

export function redactDelegationText(text, extraSecrets = []) {
  if (typeof text !== "string" || !text) return text || "";
  let out = redactSecretsInText(text, extraSecrets);
  out = out.replace(SECRET_PATTERNS[0], "$1[REDACTED]");
  out = out.replace(SECRET_PATTERNS[1], "[REDACTED]");
  out = out.replace(SECRET_PATTERNS[2], "[REDACTED_PRIVATE_KEY]");
  out = out.replace(SECRET_PATTERNS[3], "$1=[REDACTED]");
  return out;
}

export function redactStringArray(list, extraSecrets = []) {
  if (!Array.isArray(list)) return [];
  return list.map((item) =>
    typeof item === "string" ? redactDelegationText(item, extraSecrets) : String(item ?? "")
  );
}
