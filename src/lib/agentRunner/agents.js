// Allowlist of CLI agents with a known headless (non-interactive) invocation.
// Anything not here is intentionally unspawnable from the dashboard — arbitrary
// command execution from a UI/API surface is not an acceptable risk.
const arg = (prompt) => [String(prompt)].flat();

export const AGENT_RUNNERS = {
  claude: {
    bin: "claude",
    mode: "manual",
    buildArgs: (prompt) => ["-p", ...arg(prompt), "--output-format", "text", "--permission-mode", "manual"],
  },
  devin: {
    bin: "devin",
    mode: "auto",
    buildArgs: (prompt) => ["-p", ...arg(prompt), "--permission-mode", "auto"],
  },
  goose: {
    bin: "goose",
    mode: "auto",
    buildArgs: (prompt) => ["run", "-t", String(prompt)],
  },
};

export function isSupportedAgent(provider) {
  return Boolean(AGENT_RUNNERS[provider]);
}

export function getRunner(provider) {
  return AGENT_RUNNERS[provider] || null;
}

export function runnerDisplay(provider) {
  const r = AGENT_RUNNERS[provider];
  return r ? { bin: r.bin, mode: r.mode } : null;
}

export const MAX_PROMPT_CHARS = 6000;
