import { listModelAgentRunsForUi, modelAgentStats } from "@/lib/modelAgent/runner.js";

export const dynamic = "force-dynamic";

// Server-side delta stream: pushes changed runs so the dashboard stays live without client polling.
export async function GET(request) {
  const encoder = new TextEncoder();
  let timer = null;
  let closed = false;
  const seen = new Map();

  const cleanup = () => {
    if (closed) return;
    closed = true;
    if (timer) clearInterval(timer);
  };
  request.signal.addEventListener("abort", cleanup, { once: true });

  const stream = new ReadableStream({
    async start(controller) {
      const push = (payload) => {
        if (closed) return;
        try {
          controller.enqueue(encoder.encode(`data: ${JSON.stringify(payload)}\n\n`));
        } catch {
          cleanup();
        }
      };

      const tick = async () => {
        if (closed) return;
        try {
          const runs = await listModelAgentRunsForUi(50);
          for (const run of runs) {
            const stamp = `${run.status}|${run.updatedAt}|${(run.output || "").length}|${run.tokensTotal}|${run.delegationStatus || ""}|${run.riskMeta?.risk || ""}|${run.riskMeta?.level || ""}`;
            if (seen.get(run.id) === stamp) continue;
            seen.set(run.id, stamp);
            push({ type: "run", run });
          }
          push({ type: "stats", stats: modelAgentStats(), count: runs.length });
        } catch (e) {
          push({ type: "error", message: e.message });
        }
      };

      await tick();
      timer = setInterval(tick, 800);
    },
    cancel() {
      cleanup();
    },
  });

  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    },
  });
}
