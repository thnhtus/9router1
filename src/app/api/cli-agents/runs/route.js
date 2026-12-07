import { NextResponse } from "next/server";
import { AGENT_RUNNERS, isSupportedAgent, getMaxPromptChars } from "@/lib/agentRunner/agents.js";
import { listRuns, startAgentRun, runnerStats } from "@/lib/agentRunner/runner.js";

export const dynamic = "force-dynamic";

export async function GET(request) {
  try {
    const limit = Math.min(Number(request.nextUrl.searchParams.get("limit")) || 50, 200);
    const runs = await listRuns({ limit });
    return NextResponse.json({ runs, stats: runnerStats() });
  } catch (error) {
    console.log("Error listing agent runs:", error);
    return NextResponse.json({ error: "Failed to list agent runs" }, { status: 500 });
  }
}

export async function POST(request) {
  try {
    const body = (await request.json().catch(() => ({}))) || {};
    const {
      provider,
      prompt,
      cwd,
      delegationContract = null,
      delegationLevel = "full",
      parentRunId = null,
      allowConcurrent = false,
    } = body;

    if (!isSupportedAgent(provider)) {
      const supported = Object.keys(AGENT_RUNNERS);
      return NextResponse.json({ error: `Unsupported provider "${provider}". Supported: ${supported.join(", ")}` }, { status: 400 });
    }
    if (!delegationContract && (!prompt || String(prompt).trim().length === 0)) {
      return NextResponse.json({ error: "Prompt or delegationContract is required" }, { status: 400 });
    }
    const maxChars = getMaxPromptChars();
    if (!delegationContract && String(prompt).length > maxChars) {
      return NextResponse.json({ error: `Prompt too long (${String(prompt).length}/${maxChars} chars)` }, { status: 400 });
    }

    const run = await startAgentRun({
      provider,
      prompt,
      cwd,
      delegationContract,
      delegationLevel,
      parentRunId,
      allowConcurrent: Boolean(allowConcurrent),
    });
    const warnings = Array.isArray(run?.warnings) ? run.warnings : [];
    return NextResponse.json({ run, warnings }, { status: 202 });
  } catch (error) {
    console.log("Error starting agent run:", error);
    const msg = error.message || "Failed to start agent run";
    if (error.status === 409) {
      return NextResponse.json({ error: msg }, { status: 409 });
    }
    const isBadInput = /allowlist|Prompt|working directory|Invalid|delegationContract|delegationLevel|goal|too long/i.test(msg);
    const status = isBadInput ? 400 : 500;
    return NextResponse.json({ error: msg }, { status });
  }
}
