import { NextResponse } from "next/server";
import { getWorkflowByNameOrId } from "@/lib/db/repos/agentWorkflowsRepo.js";
import { startWorkflowRun } from "@/lib/agentRunner/workflowRunner.js";
import { fireAgentAutomation } from "@/lib/agentRunner/automations.js";
import { isModelAgentRunRequest } from "@/lib/modelAgent/requestTrace.js";
import { createTriggerEvent } from "@/lib/db/repos/agentWorkflowEventsRepo.js";
import { summarizeTriggerInput, WORKFLOW_TRIGGER_OUTCOMES } from "@/lib/agentRunner/workflowConfig.js";

const WORKFLOW_MODEL_PREFIX = "workflow/";

export function isWorkflowModel(modelStr) {
  return typeof modelStr === "string" && modelStr.startsWith(WORKFLOW_MODEL_PREFIX);
}

export function extractLastUserText(body) {
  const msgs = body?.messages || (Array.isArray(body?.input) ? body.input : []);
  if (!Array.isArray(msgs)) return "";
  const m = [...msgs].reverse().find((x) => x?.role === "user");
  const c = m?.content;
  if (typeof c === "string") return c;
  return Array.isArray(c) ? c.map((p) => p?.text || "").join(" ").trim() : "";
}

function formatWorkflowOutput(run) {
  const steps = Array.isArray(run?.stepResults) ? run.stepResults : [];
  const lastWithOutput = [...steps].reverse().find((s) => s?.output && String(s.output).trim());
  const finalOutput = lastWithOutput ? String(lastWithOutput.output).trim() : "";
  const summaryLines = steps.map((s, idx) =>
    `- Step ${idx + 1} (${s.name} · ${s.type}:${s.target}): ${s.status}${s.childRunId ? ` [${s.childRunId}]` : ""}`,
  );
  const header = `[Workflow "${run?.workflowName}" · ${run?.status} · ${run?.id}]\n${summaryLines.join("\n")}`;
  return finalOutput ? `${header}\n\n${finalOutput}` : header;
}

function buildCompletionJson(modelStr, content, runId) {
  return {
    id: `chatcmpl-${runId || Date.now()}`,
    object: "chat.completion",
    created: Math.floor(Date.now() / 1000),
    model: modelStr,
    choices: [
      {
        index: 0,
        message: { role: "assistant", content },
        finish_reason: "stop",
      },
    ],
    usage: { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 },
  };
}

function buildSseResponse(modelStr, content, runId) {
  const encoder = new TextEncoder();
  const id = `chatcmpl-${runId || Date.now()}`;
  const created = Math.floor(Date.now() / 1000);
  const chunks = [
    {
      id,
      object: "chat.completion.chunk",
      created,
      model: modelStr,
      choices: [{ index: 0, delta: { role: "assistant", content }, finish_reason: null }],
    },
    {
      id,
      object: "chat.completion.chunk",
      created,
      model: modelStr,
      choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
    },
  ];

  const stream = new ReadableStream({
    start(controller) {
      for (const c of chunks) {
        controller.enqueue(encoder.encode(`data: ${JSON.stringify(c)}\n\n`));
      }
      controller.enqueue(encoder.encode("data: [DONE]\n\n"));
      controller.close();
    },
  });

  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "Access-Control-Allow-Origin": "*",
    },
  });
}

/**
 * Execute a workflow directly when a chat request targets `model: "workflow/<nameOrId>"`.
 */
export async function handleWorkflowChat({ request, body, modelStr, sessionId }, customDeps = null) {
  if (isModelAgentRunRequest(request?.headers)) {
    return NextResponse.json(
      { error: { message: "Recursive workflow model invocation is not allowed from a model-agent run", type: "invalid_request_error" } },
      { status: 400 },
    );
  }

  const lookup = customDeps?.getWorkflowByNameOrId || getWorkflowByNameOrId;
  const runStarter = customDeps?.startWorkflowRun || startWorkflowRun;

  const target = modelStr.slice(WORKFLOW_MODEL_PREFIX.length).trim();
  const workflow = await lookup(target);
  if (!workflow) {
    return NextResponse.json(
      { error: { message: `Workflow not found: ${target}`, type: "invalid_request_error" } },
      { status: 404 },
    );
  }
  if (!workflow.enabled) {
    return NextResponse.json(
      { error: { message: `Workflow "${workflow.name}" is disabled`, type: "invalid_request_error" } },
      { status: 400 },
    );
  }

  const userText = extractLastUserText(body);
  let run;
  try {
    run = await runStarter(workflow.id, {
      input: { text: userText, model: modelStr, sessionId: sessionId || "" },
      triggerType: "manual",
      awaitCompletion: true,
    });
    await createTriggerEvent({
      workflowId: workflow.id,
      workflowName: workflow.name,
      triggerType: "manual",
      outcome: run?.status === "succeeded" ? WORKFLOW_TRIGGER_OUTCOMES.FIRED : WORKFLOW_TRIGGER_OUTCOMES.FAILED,
      reason: run?.status === "succeeded" ? "workflow model invocation completed" : (run?.error || run?.status || "workflow failed"),
      runId: run?.id || null,
      inputSummary: summarizeTriggerInput({ text: userText, model: modelStr }),
    }).catch(() => {});
  } catch (err) {
    await createTriggerEvent({
      workflowId: workflow.id,
      workflowName: workflow.name,
      triggerType: "manual",
      outcome: WORKFLOW_TRIGGER_OUTCOMES.FAILED,
      reason: err?.message || String(err),
      inputSummary: summarizeTriggerInput({ text: userText, model: modelStr }),
    }).catch(() => {});
    throw err;
  }

  if (run?.status !== "succeeded") {
    const errMsg = run?.error || `Workflow finished with status: ${run?.status}`;
    if (body?.stream) {
      return buildSseResponse(modelStr, `${formatWorkflowOutput(run)}\n\nError: ${errMsg}`, run?.id);
    }
    return NextResponse.json(
      { error: { message: errMsg, type: "workflow_error", workflowRunId: run?.id } },
      { status: 500 },
    );
  }

  const content = formatWorkflowOutput(run);
  if (body?.stream) {
    return buildSseResponse(modelStr, content, run?.id);
  }
  return NextResponse.json(buildCompletionJson(modelStr, content, run?.id));
}

/**
 * Fire enabled `chat-message` workflows in the background for normal user chat requests.
 */
export function triggerChatMessageWorkflows({ request, body, modelStr, sessionId, isSkillPickRequest }, customFire = null) {
  if (
    isSkillPickRequest ||
    request?.headers?.get?.("x-9r-workflow-select") === "1" ||
    isModelAgentRunRequest(request?.headers) ||
    isWorkflowModel(modelStr)
  ) {
    return null;
  }
  const text = extractLastUserText(body);
  if (!text) return null;
  const fire = customFire || fireAgentAutomation;
  return fire("chat-message", {
    text,
    input: text,
    model: modelStr,
    sessionId: sessionId || "",
  }).catch(() => {});
}
