// Allowlist of CLI agents with a known headless (non-interactive) invocation.
// Anything not here is intentionally unspawnable from the dashboard — arbitrary
// command execution from a UI/API surface is not an acceptable risk.
const arg = (prompt) => [String(prompt)].flat();

const DEFAULT_MAX_PROMPT_CHARS = 24000;

export function getMaxPromptChars() {
  const n = Number(process.env.CLI_AGENT_MAX_PROMPT_CHARS);
  if (Number.isFinite(n) && n >= 4000) return Math.min(Math.floor(n), 100000);
  return DEFAULT_MAX_PROMPT_CHARS;
}

export const MAX_PROMPT_CHARS = DEFAULT_MAX_PROMPT_CHARS;

function claudePermissionMode(level) {
  if (level === "advise-only") return "plan";
  if (level === "partial") return "default";
  return "acceptEdits";
}

function devinPermissionMode(level) {
  if (level === "advise-only" || level === "partial") return "manual";
  return "auto";
}

export const AGENT_RUNNERS = {
  claude: {
    bin: "claude",
    mode: "manual",
    capabilities: {
      softInterrupt: true,
      sessionResume: true,
      postureEnforcement: "native",
    },
    buildArgs: (prompt, { level = "full", streamJson = false } = {}) => [
      "-p",
      ...arg(prompt),
      "--output-format",
      streamJson ? "stream-json" : "text",
      ...(streamJson ? ["--verbose"] : []),
      "--permission-mode",
      claudePermissionMode(level),
    ],
    buildResumeArgs: (sessionId, prompt) => [
      "--resume",
      String(sessionId),
      "-p",
      ...arg(prompt),
      "--output-format",
      "text",
      "--permission-mode",
      "plan",
    ],
  },
  devin: {
    bin: "devin",
    mode: "auto",
    capabilities: {
      softInterrupt: false,
      sessionResume: false,
      postureEnforcement: "native",
    },
    buildArgs: (prompt, { level = "full" } = {}) => [
      "-p",
      ...arg(prompt),
      "--permission-mode",
      devinPermissionMode(level),
    ],
  },
  goose: {
    bin: "goose",
    mode: "auto",
    capabilities: {
      softInterrupt: false,
      sessionResume: false,
      postureEnforcement: "prompt-only",
    },
    buildArgs: (prompt) => ["run", "-t", String(prompt)],
  },
  pi: {
    bin: "pi",
    mode: "auto",
    capabilities: {
      softInterrupt: false,
      sessionResume: false,
      postureEnforcement: "native",
    },
    buildArgs: (prompt, { level = "full" } = {}) => [
      "-p",
      "--mode",
      "text",
      ...(level === "advise-only" ? ["--tools", "read"] : []),
      "--",
      ...arg(prompt),
    ],
  },
};

export function isSupportedAgent(provider) {
  return Boolean(AGENT_RUNNERS[provider]);
}

export function getRunner(provider) {
  return AGENT_RUNNERS[provider] || null;
}

export function getAgentCapabilities(provider) {
  const r = AGENT_RUNNERS[provider];
  if (!r) {
    return { softInterrupt: false, sessionResume: false, postureEnforcement: "none" };
  }
  return { ...r.capabilities };
}

export function runnerDisplay(provider) {
  const r = AGENT_RUNNERS[provider];
  return r ? { bin: r.bin, mode: r.mode, capabilities: { ...r.capabilities } } : null;
}
