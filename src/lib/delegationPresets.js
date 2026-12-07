// Built-in Delegation Instruction Presets (manageable via /dashboard/prompt-instructions).

export const DELEGATION_PRESETS = [
  {
    presetId: "delegation-checkpoint-summary",
    name: "Delegation: Checkpoint Summary",
    scope: "global",
    target: "",
    priority: 10,
    description: "Requires agents to list changed files, assumptions made, and excluded paths/cases.",
    text: [
      "[Delegation Checkpoint Requirement]",
      "Before concluding any implementation task, provide a concise Checkpoint Summary listing:",
      "1. Exact files created, modified, or deleted.",
      "2. Any assumptions made or ambiguities resolved.",
      "3. Any edge cases, paths, or tests intentionally excluded.",
    ].join("\n"),
  },
  {
    presetId: "delegation-ambiguity-strict",
    name: "Delegation: Strict Ambiguity Protocol",
    scope: "global",
    target: "",
    priority: 15,
    description: "Instructs agents to stop and ask before guessing on auth, payments, schemas, or architecture.",
    text: [
      "[Delegation Ambiguity Protocol]",
      "If requirements are ambiguous on authentication, authorization, payments, database schema/migrations, or public API contracts: STOP and ask for clarification instead of guessing or introducing new dependencies.",
    ].join("\n"),
  },
  {
    presetId: "delegation-scope-guard",
    name: "Delegation: Scope & Dependency Guard",
    scope: "global",
    target: "",
    priority: 20,
    description: "Prevents unrequested refactors, new dependencies, and edits outside the requested scope.",
    text: [
      "[Delegation Scope Guard]",
      "Modify ONLY files directly required by the task. Do not refactor unrelated code, do not add new dependencies without explicit approval, and preserve existing error handling and public response contracts.",
    ].join("\n"),
  },
];

export function mergePresetsWithInstructions(promptInstructions = []) {
  const list = Array.isArray(promptInstructions) ? promptInstructions : [];
  return DELEGATION_PRESETS.map((preset) => {
    const existing = list.find(
      (item) => item?.presetId === preset.presetId || item?.name === preset.name,
    );
    return {
      ...preset,
      enabled: Boolean(existing && existing.enabled !== false),
      instructionId: existing?.id || null,
    };
  });
}
