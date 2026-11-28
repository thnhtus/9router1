import { afterEach, describe, expect, it, vi } from "vitest";
import { createAutomation, deleteAutomation, getAutomation, updateAutomation } from "../../src/lib/db/repos/agentAutomationsRepo.js";
import { fireAgentAutomation } from "../../src/lib/agentRunner/automations.js";
import { startAgentRun } from "../../src/lib/agentRunner/runner.js";

vi.mock("../../src/lib/agentRunner/runner.js", () => ({
  startAgentRun: vi.fn(),
}));

const createdIds = [];

const addAutomation = async (data) => {
  const auto = await createAutomation(data);
  createdIds.push(auto.id);
  return auto;
};

afterEach(async () => {
  for (const id of createdIds.splice(0)) await deleteAutomation(id);
  vi.clearAllMocks();
});

describe("agent automations repo", () => {
  it("creates, updates partially and deletes", async () => {
    const auto = await addAutomation({
      name: `repo-${Date.now()}`,
      triggerType: "webhook",
      agent: "claude",
      prompt: "hello",
      cooldownSeconds: 30,
    });
    expect(auto.enabled).toBe(false);
    expect(auto.cooldownSeconds).toBe(30);

    const updated = await updateAutomation(auto.id, { enabled: true });
    expect(updated.enabled).toBe(true);
    expect(updated.prompt).toBe("hello");

    expect(await updateAutomation("missing-id", { enabled: true })).toBeNull();
    await deleteAutomation(auto.id);
    expect(await getAutomation(auto.id)).toBeNull();
  });
});

describe("agent automations firing", () => {
  it("filters by trigger, fills placeholders, then applies cooldown", async () => {
    const match = await addAutomation({
      name: `webhook-${Date.now()}`,
      triggerType: "webhook",
      agent: "claude",
      prompt: "Fix {combo} after {streak}: {err}; missing={nope}",
      enabled: true,
      cooldownSeconds: 3600,
    });
    await addAutomation({
      name: `task-${Date.now()}`,
      triggerType: "task-done",
      agent: "claude",
      prompt: "Done {taskId}",
      enabled: true,
    });
    startAgentRun.mockResolvedValue({ id: "run-test" });

    const fired = await fireAgentAutomation("webhook", { combo: "router", streak: 3, err: "timeout" });
    expect(fired).toContainEqual(expect.objectContaining({ id: match.id, fired: true }));
    expect(startAgentRun).toHaveBeenCalledWith(expect.objectContaining({
      provider: "claude",
      prompt: "Fix router after 3: timeout; missing=",
    }));

    const cooled = await fireAgentAutomation("webhook", { combo: "router" });
    expect(cooled).toContainEqual(expect.objectContaining({ id: match.id, fired: false, reason: "cooldown" }));
    expect(startAgentRun).toHaveBeenCalledTimes(1);
  });

  it("skips disabled automations and unknown triggers", async () => {
    await addAutomation({
      name: `disabled-${Date.now()}`,
      triggerType: "webhook",
      agent: "claude",
      prompt: "should not run",
      enabled: false,
    });
    expect(await fireAgentAutomation("unknown", {})).toEqual([]);
    expect(await fireAgentAutomation("webhook", {})).toEqual([]);
    expect(startAgentRun).not.toHaveBeenCalled();
  });

  it("reports spawn failures per automation instead of throwing", async () => {
    await addAutomation({
      name: `failing-${Date.now()}`,
      triggerType: "combo-fail",
      agent: "claude",
      prompt: "boom",
      enabled: true,
      cooldownSeconds: 0,
    });
    startAgentRun.mockRejectedValue(new Error("spawn exploded"));

    const results = await fireAgentAutomation("combo-fail", {});
    expect(results).toContainEqual(expect.objectContaining({ fired: false, reason: "spawn exploded" }));
  });
});
