import { describe, it, expect } from "vitest";
import { classifyPath, validatePatterns } from "../../src/lib/agentRunner/scopeMatcher.js";
import { redactDelegationText } from "../../src/lib/agentRunner/redact.js";
import { validateDelegationContract, compileDelegationPrompt } from "../../src/lib/agentRunner/contract.js";
import { AGENT_RUNNERS, getAgentCapabilities, getMaxPromptChars } from "../../src/lib/agentRunner/agents.js";
import { parseClaudeStreamLine } from "../../src/lib/agentRunner/runner.js";

describe("Bounded Delegation Contract & Scope Matcher (US1)", () => {
  it("gives Out-of-Scope precedence over In-Scope", () => {
    const scope = {
      inScope: ["src/**"],
      outOfScope: ["src/auth/**", "package.json"],
    };
    expect(classifyPath("src/auth/jwt.js", scope)).toBe("forbidden");
    expect(classifyPath("src/routes/products.js", scope)).toBe("in-scope");
    expect(classifyPath("README.md", scope)).toBe("out-of-scope");
  });

  it("rejects absolute paths and .. traversal in scope patterns", () => {
    expect(validatePatterns(["/etc/passwd"]).ok).toBe(false);
    expect(validatePatterns(["../secrets.env"]).ok).toBe(false);
    expect(validatePatterns(["src/routes/*.js", "tests/unit/**"]).ok).toBe(true);
  });

  it("redacts API keys, bearer tokens, and .env secrets from contract fields", () => {
    const input = "Use key sk-test1234567890abcdef1234 and API_KEY=supersecretvalue123";
    const scrubbed = redactDelegationText(input);
    expect(scrubbed).not.toContain("sk-test1234567890abcdef1234");
    expect(scrubbed).not.toContain("supersecretvalue123");
    expect(scrubbed).toContain("[REDACTED]");
  });

  it("compiles Out-of-Scope before In-Scope and enforces advise-only posture", () => {
    const { contract, warnings } = validateDelegationContract(
      {
        goal: "Analyze caching options with token sk-secret1234567890abcdef",
        inScope: ["src/routes/products.js"],
        outOfScope: ["src/auth/**"],
        constraints: ["No new deps"],
      },
      "advise-only",
    );
    expect(warnings).toEqual([]);
    expect(contract.ambiguityProtocol).toBe("stop-and-ask");
    expect(contract.goal).not.toContain("sk-secret1234567890abcdef");

    const prompt = compileDelegationPrompt(contract, "advise-only");
    expect(prompt.indexOf("## Out of Scope — Do Not Touch")).toBeLessThan(prompt.indexOf("## In Scope"));
    expect(prompt).toContain("Do NOT modify, create, or delete any files");
  });

  it("warns unbounded_scope when inScope is empty", () => {
    const { warnings } = validateDelegationContract({ goal: "Inspect logs" }, "partial");
    expect(warnings).toContain("unbounded_scope");
  });

  it("maps per-agent posture flags and capabilities accurately", () => {
    expect(getMaxPromptChars()).toBeGreaterThanOrEqual(24000);

    const claudePlan = AGENT_RUNNERS.claude.buildArgs("hi", { level: "advise-only" });
    expect(claudePlan).toContain("plan");
    expect(claudePlan).not.toContain("--dangerously-skip-permissions");

    const claudePartial = AGENT_RUNNERS.claude.buildArgs("hi", { level: "partial", streamJson: true });
    expect(claudePartial).toContain("default");
    expect(claudePartial).toContain("stream-json");
    expect(claudePartial).toContain("--verbose");

    const claudeFull = AGENT_RUNNERS.claude.buildArgs("hi", { level: "full" });
    expect(claudeFull).toContain("acceptEdits");

    expect(getAgentCapabilities("claude").softInterrupt).toBe(true);
    expect(getAgentCapabilities("goose").postureEnforcement).toBe("prompt-only");
    expect(getAgentCapabilities("goose").softInterrupt).toBe(false);
  });

  it("extracts session_id and detects tool_error frames from Claude stream-json", () => {
    const initLine = JSON.stringify({ type: "system", session_id: "sess-abc-123" });
    const parsedInit = parseClaudeStreamLine(initLine);
    expect(parsedInit.sessionId).toBe("sess-abc-123");
    expect(parsedInit.isToolError).toBe(false);

    const errLine = JSON.stringify({
      type: "user",
      session_id: "sess-abc-123",
      message: {
        content: [{ type: "tool_result", is_error: true, content: "ENOENT: file not found" }],
      },
    });
    const parsedErr = parseClaudeStreamLine(errLine);
    expect(parsedErr.sessionId).toBe("sess-abc-123");
    expect(parsedErr.isToolError).toBe(true);
    expect(parsedErr.errorSignature).toContain("ENOENT: file not found");
  });
});
