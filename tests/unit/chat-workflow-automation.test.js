import { afterEach, describe, expect, it, vi } from "vitest";
import { createWorkflow, deleteWorkflow, deleteWorkflowRun } from "../../src/lib/db/repos/agentWorkflowsRepo.js";
import { matchesChatFilter, fireAgentAutomation } from "../../src/lib/agentRunner/automations.js";
import { isWorkflowModel, handleWorkflowChat, triggerChatMessageWorkflows } from "../../src/sse/services/chatWorkflow.js";

const createdWorkflowIds = [];
const createdRunIds = [];

const addWorkflow = async (data) => {
  const wf = await createWorkflow(data);
  createdWorkflowIds.push(wf.id);
  return wf;
};

afterEach(async () => {
  for (const id of createdRunIds.splice(0)) await deleteWorkflowRun(id);
  for (const id of createdWorkflowIds.splice(0)) await deleteWorkflow(id);
  vi.clearAllMocks();
});

describe("matchesChatFilter", () => {
  it("matches empty filter, case-insensitive substring, and regex", () => {
    expect(matchesChatFilter("", "anything")).toBe(true);
    expect(matchesChatFilter("@auto", "Please @AUTO fix bug")).toBe(true);
    expect(matchesChatFilter("@auto", "normal chat")).toBe(false);
    expect(matchesChatFilter("/^fix\\b/i", "Fix login bug")).toBe(true);
    expect(matchesChatFilter("/^fix\\b/i", "please fix login")).toBe(false);
    expect(matchesChatFilter("/[invalid/", "test /[invalid/ regex")).toBe(true);
  });
});

describe("handleWorkflowChat (virtual model workflow/<name>)", () => {
  it("executes workflow and returns OpenAI JSON completion", async () => {
    const wf = await addWorkflow({
      name: `chat-wf-${Date.now()}`,
      triggerType: "manual",
      enabled: true,
      steps: [
        { id: "s1", name: "Plan", type: "model-agent", model: "openai/gpt-4o", prompt: "Plan {input}" },
      ],
    });

    expect(isWorkflowModel(`workflow/${wf.name}`)).toBe(true);
    expect(isWorkflowModel("openai/gpt-4o")).toBe(false);

    const res = await handleWorkflowChat(
      {
        request: new Request("http://localhost/api/v1/chat/completions", { method: "POST" }),
        body: { model: `workflow/${wf.name}`, stream: false, messages: [{ role: "user", content: "Add dark mode" }] },
        modelStr: `workflow/${wf.name}`,
        sessionId: "sess-1",
      },
      {
        startWorkflowRun: vi.fn(async () => ({
          id: "wrun-123",
          workflowName: wf.name,
          status: "succeeded",
          stepResults: [{ name: "Plan", type: "model-agent", target: "openai/gpt-4o", status: "succeeded", childRunId: "mrun-1", output: "PLAN_READY" }],
        })),
      },
    );

    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.object).toBe("chat.completion");
    expect(json.model).toBe(`workflow/${wf.name}`);
    expect(json.choices[0].message.content).toContain("PLAN_READY");
  });

  it("streams SSE chunks when stream=true", async () => {
    const wf = await addWorkflow({
      name: `stream-wf-${Date.now()}`,
      triggerType: "manual",
      enabled: true,
      steps: [{ id: "s1", name: "Pi", type: "cli-agent", agent: "pi", prompt: "{input}" }],
    });

    const res = await handleWorkflowChat(
      {
        request: new Request("http://localhost/api/v1/chat/completions", { method: "POST" }),
        body: { model: `workflow/${wf.name}`, stream: true, messages: [{ role: "user", content: "hi" }] },
        modelStr: `workflow/${wf.name}`,
      },
      {
        startWorkflowRun: vi.fn(async () => ({
          id: "wrun-sse",
          workflowName: wf.name,
          status: "succeeded",
          stepResults: [{ name: "Pi", type: "cli-agent", target: "pi", status: "succeeded", childRunId: "run-1", output: "STREAM_OK" }],
        })),
      },
    );

    expect(res.headers.get("content-type")).toContain("text/event-stream");
    const text = await res.text();
    expect(text).toContain("chat.completion.chunk");
    expect(text).toContain("STREAM_OK");
    expect(text).toContain("data: [DONE]");
  });

  it("blocks recursive invocation from x-9r-model-agent-run", async () => {
    const res = await handleWorkflowChat({
      request: new Request("http://localhost/api/v1/chat/completions", {
        method: "POST",
        headers: { "x-9r-model-agent-run": "mrun-1" },
      }),
      body: { model: "workflow/anything", messages: [{ role: "user", content: "hi" }] },
      modelStr: "workflow/anything",
    });
    expect(res.status).toBe(400);
  });
});

describe("chat-message background trigger", () => {
  it("skips internal requests and fires matching chat-message workflows", async () => {
    const wf = await addWorkflow({
      name: `bg-chat-${Date.now()}`,
      triggerType: "chat-message",
      chatFilter: "@auto",
      enabled: true,
      cooldownSeconds: 3600,
      steps: [{ id: "s1", name: "Triage", type: "model-agent", model: "openai/gpt-4o", prompt: "{input}" }],
    });

    const skipped = triggerChatMessageWorkflows({
      request: new Request("http://localhost/api/v1/chat/completions", {
        method: "POST",
        headers: { "x-9r-model-agent-run": "mrun-1" },
      }),
      body: { messages: [{ role: "user", content: "@auto do something" }] },
      modelStr: "openai/gpt-4o",
      isSkillPickRequest: false,
    });
    expect(skipped).toBeNull();

    const noMatch = await fireAgentAutomation("chat-message", { text: "hello world", input: "hello world" });
    expect(noMatch.find((r) => r.id === wf.id)).toBeUndefined();

    const matched = await fireAgentAutomation("chat-message", { text: "@auto fix test", input: "@auto fix test" });
    const res = matched.find((r) => r.id === wf.id);
    expect(res?.fired).toBe(true);
    if (res?.workflowRunId) createdRunIds.push(res.workflowRunId);
  });
});

describe("chat-message auto-select safety", () => {
  it("does not break when auto-select evaluation errors (fail-open)", async () => {
    const wf = await addWorkflow({
      name: `auto-wf-${Date.now()}`,
      triggerType: "chat-message",
      autoSelect: true,
      enabled: true,
      cooldownSeconds: 0,
      steps: [{ id: "s1", name: "Triage", type: "model-agent", model: "openai/gpt-4o", prompt: "{input}" }],
    });

    const res = await fireAgentAutomation("chat-message", { text: "please fix build", input: "please fix build" }, {
      listWorkflows: async () => [wf],
      hasActiveWorkflowRun: async () => false,
      countActiveWorkflowRuns: async () => 0,
      createTriggerEvent: async () => ({ id: "evt-1" }),
      fireAutoSelectWorkflow: async () => ({ id: wf.id, name: wf.name, kind: "workflow", fired: false, autoSelected: true, reason: "selector timeout", outcome: "failed" }),
    });

    const r = res.find((x) => x.id === wf.id && x.autoSelected);
    expect(r?.fired).toBe(false);
    expect(r?.autoSelected).toBe(true);
  });
});
