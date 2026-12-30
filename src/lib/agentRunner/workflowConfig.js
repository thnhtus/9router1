export const WORKFLOW_TRIGGERS = ["manual", "webhook", "combo-fail", "task-done", "delegation-alert", "chat-message", "schedule"];

export const WORKFLOW_RUN_STATUSES = {
  QUEUED: "queued",
  RUNNING: "running",
  SUCCEEDED: "succeeded",
  FAILED: "failed",
  STOPPED: "stopped",
  TIMED_OUT: "timed_out",
  INTERRUPTED: "interrupted",
  SKIPPED: "skipped",
};

export const WORKFLOW_STEP_STATUSES = {
  PENDING: "pending",
  RUNNING: "running",
  SUCCEEDED: "succeeded",
  FAILED: "failed",
  STOPPED: "stopped",
  TIMED_OUT: "timed_out",
  SKIPPED: "skipped",
};

export const WORKFLOW_TRIGGER_OUTCOMES = {
  FIRED: "fired",
  SKIPPED_COOLDOWN: "skipped-cooldown",
  SKIPPED_ALREADY_RUNNING: "skipped-already-running",
  SKIPPED_CONCURRENCY_LIMIT: "skipped-concurrency-limit",
  SKIPPED_DISABLED: "skipped-disabled",
  SKIPPED_NO_MATCH: "skipped-no-match",
  REJECTED: "rejected",
  FAILED: "failed",
};

export const WORKFLOW_DEFAULTS = {
  cooldownSeconds: 60,
  maxStepTimeoutMs: 120_000,
  maxRunTimeoutMs: 300_000,
  maxRetries: 2,
  maxAttempts: 3,
  globalConcurrency: 3,
  outputCapChars: 32_000,
  runRetentionMax: 500,
  runRetentionDays: 14,
  eventRetentionDays: 14,
  pollMs: 500,
};

export const ACTIVE_WORKFLOW_RUN_STATUSES = new Set([
  WORKFLOW_RUN_STATUSES.QUEUED,
  WORKFLOW_RUN_STATUSES.RUNNING,
]);

export const TERMINAL_WORKFLOW_RUN_STATUSES = new Set([
  WORKFLOW_RUN_STATUSES.SUCCEEDED,
  WORKFLOW_RUN_STATUSES.FAILED,
  WORKFLOW_RUN_STATUSES.STOPPED,
  WORKFLOW_RUN_STATUSES.TIMED_OUT,
  WORKFLOW_RUN_STATUSES.INTERRUPTED,
  WORKFLOW_RUN_STATUSES.SKIPPED,
]);

export function clampInt(value, { min, max, fallback }) {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, Math.floor(n)));
}

export function normalizeWorkflowConfig(input = {}, existing = {}) {
  const maxRetries = clampInt(
    input.maxRetries ?? existing.maxRetries ?? WORKFLOW_DEFAULTS.maxRetries,
    { min: 0, max: 2, fallback: WORKFLOW_DEFAULTS.maxRetries },
  );
  const maxStepTimeoutMs = clampInt(
    input.maxStepTimeoutMs ?? existing.maxStepTimeoutMs ?? WORKFLOW_DEFAULTS.maxStepTimeoutMs,
    { min: 1000, max: 900_000, fallback: WORKFLOW_DEFAULTS.maxStepTimeoutMs },
  );
  const maxRunTimeoutMs = clampInt(
    input.maxRunTimeoutMs ?? existing.maxRunTimeoutMs ?? WORKFLOW_DEFAULTS.maxRunTimeoutMs,
    { min: maxStepTimeoutMs, max: 3_600_000, fallback: Math.max(WORKFLOW_DEFAULTS.maxRunTimeoutMs, maxStepTimeoutMs) },
  );
  return { maxRetries, maxStepTimeoutMs, maxRunTimeoutMs };
}

export function capText(value, maxChars = WORKFLOW_DEFAULTS.outputCapChars) {
  const text = value == null ? "" : String(value);
  if (text.length <= maxChars) return text;
  return `${text.slice(0, Math.max(0, maxChars - 20))}\n...[truncated]`;
}

export function isTransientWorkflowError(errOrMessage, status = null) {
  const msg = String(errOrMessage?.message || errOrMessage || "").toLowerCase();
  if (status === 408 || status === 409 || status === 425 || status === 429) return true;
  if (status >= 500 && status <= 599) return true;
  return [
    "timeout",
    "timed out",
    "etimedout",
    "econnreset",
    "econnrefused",
    "socket hang up",
    "network",
    "temporar",
    "unavailable",
    "aborted",
    "rate limit",
  ].some((p) => msg.includes(p));
}

export function isNonRetryableWorkflowError(errOrMessage) {
  const msg = String(errOrMessage?.message || errOrMessage || "").toLowerCase();
  return [
    "validation",
    "invalid",
    "unauthorized",
    "forbidden",
    "permission",
    "disabled",
    "not found",
    "unknown model",
    "already has an active mutating run",
    "unsupported",
  ].some((p) => msg.includes(p));
}

export function summarizeTriggerInput(payload) {
  try {
    const raw = typeof payload === "string" ? payload : JSON.stringify(payload);
    return capText(raw, 2000);
  } catch {
    return capText(String(payload ?? ""), 2000);
  }
}
