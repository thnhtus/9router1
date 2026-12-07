// 5-part Delegation Contract validation and deterministic prompt compiler.
import { validatePatterns } from "./scopeMatcher.js";
import { redactDelegationText, redactStringArray } from "./redact.js";

export const DELEGATION_LEVELS = ["full", "partial", "advise-only"];
export const AMBIGUITY_PROTOCOLS = ["stop-and-ask", "assume-and-flag"];

export function validateDelegationLevel(level) {
  const val = level === undefined || level === null || level === "" ? "full" : String(level).trim();
  if (!DELEGATION_LEVELS.includes(val)) {
    throw new Error(`Invalid delegationLevel "${val}". Allowed: ${DELEGATION_LEVELS.join(", ")}`);
  }
  return val;
}

export function validateDelegationContract(input, level = "full") {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    throw new Error("delegationContract must be an object");
  }
  const normalizedLevel = validateDelegationLevel(level);

  const rawGoal = typeof input.goal === "string" ? input.goal.trim() : "";
  if (!rawGoal) throw new Error("Delegation contract goal is required");
  if (rawGoal.length > 4000) {
    throw new Error(`Delegation contract goal exceeds 4000 chars (${rawGoal.length})`);
  }

  const inRes = validatePatterns(input.inScope);
  if (!inRes.ok) throw new Error(`Invalid inScope pattern: ${inRes.error}`);
  const outRes = validatePatterns(input.outOfScope);
  if (!outRes.ok) throw new Error(`Invalid outOfScope pattern: ${outRes.error}`);

  const rawConstraints = Array.isArray(input.constraints)
    ? input.constraints.map((c) => String(c || "").trim()).filter(Boolean)
    : [];

  const defaultAmbiguity = normalizedLevel === "full" ? "assume-and-flag" : "stop-and-ask";
  const ambiguity = input.ambiguityProtocol
    ? String(input.ambiguityProtocol).trim()
    : defaultAmbiguity;
  if (!AMBIGUITY_PROTOCOLS.includes(ambiguity)) {
    throw new Error(`Invalid ambiguityProtocol "${ambiguity}". Allowed: ${AMBIGUITY_PROTOCOLS.join(", ")}`);
  }

  const contract = {
    goal: redactDelegationText(rawGoal),
    inScope: inRes.patterns,
    outOfScope: outRes.patterns,
    constraints: redactStringArray(rawConstraints),
    ambiguityProtocol: ambiguity,
    autoInterruptOnViolation: Boolean(input.autoInterruptOnViolation),
  };

  const warnings = [];
  if (contract.inScope.length === 0) {
    warnings.push("unbounded_scope");
  }

  return { contract, warnings };
}

/**
 * Compile a 5-part Delegation Contract into a deterministic prompt.
 * Places Out-of-Scope (Do-Not-Touch) BEFORE In-Scope so risk boundaries lead.
 */
export function compileDelegationPrompt(contract, level = "full") {
  const normalizedLevel = validateDelegationLevel(level);
  const outList = contract.outOfScope.length
    ? contract.outOfScope.map((p) => `- ${p}`).join("\n")
    : "- (None specified — still avoid unrelated files, secrets, and dependencies.)";

  const inList = contract.inScope.length
    ? contract.inScope.map((p) => `- ${p}`).join("\n")
    : "- (Unbounded — limit edits strictly to files directly required for the goal.)";

  const constraintList = contract.constraints.length
    ? contract.constraints.map((c) => `- ${c}`).join("\n")
    : "- Follow existing repository conventions and do not add unrequested dependencies.";

  const ambiguityText = contract.ambiguityProtocol === "stop-and-ask"
    ? "STOP and ask (or report the exact blocker) before deciding anything not explicitly specified here. Do NOT guess on architecture, schema, auth, or payment behavior."
    : "If a minor detail is ambiguous, choose the safest reversible option, avoid changing unrelated behavior, and explicitly flag every assumption in your summary.";

  const postureSection = normalizedLevel === "advise-only"
    ? "## Execution Posture (Advise-Only)\nDo NOT modify, create, or delete any files. Provide analysis, risks, and a concrete recommended plan only."
    : "## Deliverable & Checkpoint Summary\nProvide a structured summary before finishing that explicitly lists:\n1. Every file created, modified, or deleted (and why).\n2. Any assumptions made or edge cases/paths intentionally excluded.\n3. Verification checks/tests run and their exact outcomes.";

  return [
    `## Out of Scope — Do Not Touch\n${outList}`,
    `## In Scope\n${inList}`,
    `## Goal\n${contract.goal}`,
    `## Constraints\n${constraintList}`,
    `## Ambiguity Protocol\n${ambiguityText}`,
    postureSection,
  ].join("\n\n");
}
