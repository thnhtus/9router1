import { NextResponse } from "next/server";
import { AGENT_RUNNERS, isSupportedAgent, MAX_PROMPT_CHARS } from "@/lib/agentRunner/agents.js";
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
    const { provider, prompt, cwd } = body;
    if (!isSupportedAgent(provider)) {
      const supported = Object.keys(AGENT_RUNNERS);
      return NextResponse.json({ error: `Unsupported provider "${provider}". Supported: ${supported.join(", ")}` }, { status: 400 });
    }
    if (!prompt || String(prompt).trim().length === 0) {
      return NextResponse.json({ error: "Prompt is required" }, { status: 400 });
    }
    if (String(prompt).length > MAX_PROMPT_CHARS) {
      return NextResponse.json({ error: `Prompt too long (${String(prompt).length}/${MAX_PROMPT_CHARS} chars)` }, { status: 400 });
    }

    const run = await startAgentRun({ provider, prompt, cwd });
    return NextResponse.json({ run }, { status: 202 });
  } catch (error) {
    console.log("Error starting agent run:", error);
    const msg = error.message || "Failed to start agent run";
    const isBadInput = msg.includes("allowlist") || msg.includes("Prompt") || msg.includes("working directory");
    const status = isBadInput ? 400 : 500;
    return NextResponse.json({ error: error.message || "Failed to start agent run" }, { status });
  }
}