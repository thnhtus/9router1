// Cross-harness capture: harnesses that don't route their model calls through
// 9router (or that want tool/file activity recorded) POST one turn here. The turn
// is stored as a requestDetails row so evaluateSession() can score it unchanged.
//
// Auth: lives under /api/v1 so dashboardGuard requires a 9router API key.
// ponytail: one row per turn, no OTel event model; ceiling = no approvals/token
// accounting; upgrade = a real event table when a harness needs replay.

import { NextResponse } from "next/server";
import { saveRequestDetail } from "@/lib/db/repos/requestDetailsRepo.js";
import { createMemory } from "@/lib/db/repos/agentMemoriesRepo.js";
import { getSettings } from "@/lib/db/repos/settingsRepo.js";
import { redact, scheduleSessionEval } from "@/lib/memory/evaluate.js";
import {
  HARNESS_ENTRY_LIMIT,
  groupEntriesByKey,
  isUniqueViolation,
  normalizeEntry,
} from "@/lib/memory/harnessEntries.js";

export const dynamic = "force-dynamic";
function str(v) {
  if (typeof v === "string") return v;
  if (v == null) return "";
  return JSON.stringify(v);
}
const clip = (v, n) => redact(str(v)).slice(0, n ?? 8000);

export function buildTurnDetail({ sessionId, harness, model, prompt, response, tools, status, timestamp }) {
  const list = (Array.isArray(tools) ? tools : []).slice(0, 50);
  const toolLines = list
    .map((t) => `- ${clip(t?.name, 120) || "tool"}(${clip(t?.input, 400)}) -> ${clip(t?.output, 400)}`)
    .join("\n");
  return {
    provider: `harness:${clip(harness, 40) || "unknown"}`,
    model: clip(model, 120) || "harness-turn",
    sessionId,
    status: status === "error" ? "error" : "success",
    timestamp: timestamp || new Date().toISOString(),
    request: { messages: [{ role: "user", content: clip(prompt) }] },
    response: { content: [clip(response), toolLines && `Tools used:\n${toolLines}`].filter(Boolean).join("\n\n") },
  };
}

export async function POST(request) {
  let body;
  try { body = await request.json(); } catch { body = null; }
  const sessionId = body?.sessionId;
  if (typeof sessionId !== "string" || !sessionId.trim()) {
    return NextResponse.json({ error: "sessionId is required" }, { status: 400 });
  }
  const sid = sessionId.trim().slice(0, 200);
  const entries = Array.isArray(body?.entries) ? body.entries : null;
  if (!entries && !body?.prompt && !body?.response && !Array.isArray(body?.tools)) {
    return NextResponse.json({ error: "prompt, response, tools or entries is required" }, { status: 400 });
  }
  const memory = entries ? await ingestEntries(entries, { sessionId: sid, harness: body?.harness }) : null;
  if (!body?.prompt && !body?.response && !Array.isArray(body?.tools)) {
    return NextResponse.json({ ok: true, ...memory });
  }
  try {
    const detail = buildTurnDetail({ ...body, sessionId: sid });
    await saveRequestDetail(detail);
    // Store path only schedules Jev; evaluateSession still gates on memoryEvalEnabled.
    scheduleSessionEval(detail.sessionId, { ownerType: "agent", ownerId: `harness:${clip(body?.harness, 40) || "unknown"}` });
    return NextResponse.json({ ok: true, sessionId: detail.sessionId, id: detail.id ?? null, ...(memory || {}) });
  } catch (error) {
    console.error("Error ingesting harness turn:", error);
    return NextResponse.json({ error: "Failed to ingest turn" }, { status: 500 });
  }
}

// Mirrors harness memory writes (pi memory_write / scratchpad) into agentMemories
// as already-approved rows. Idempotent on metadata.entryKey (unique index), so a
// retried batch never duplicates. One bad entry is skipped, never the batch.
async function ingestEntries(rawEntries, { sessionId, harness }) {
  const list = rawEntries.slice(0, HARNESS_ENTRY_LIMIT);
  const settings = await getSettings().catch(() => null);
  if (settings?.memoryHarnessIngest === false) {
    return { accepted: 0, skipped: list.length, memories: [] };
  }
  const harnessName = clip(harness, 40) || "unknown";
  const normalized = groupEntriesByKey(
    list.map((raw, index) => normalizeEntry(raw, { sessionId, harness: harnessName, index })).filter(Boolean),
  );
  const skippedBase = list.length - normalized.length;

  const memories = [];
  let skipped = skippedBase;
  for (const entry of normalized) {
    try {
      const mem = await createMemory({
        ownerType: "agent",
        ownerId: `harness:${harnessName}`,
        type: entry.type,
        content: entry.content,
        metadata: entry.metadata,
        importance: 0.5,
      });
      memories.push({ id: mem?.id ?? null, type: entry.type, status: entry.metadata.status });
    } catch (error) {
      skipped++;
      if (!isUniqueViolation(error)) console.warn("[memory-ingest] entry failed:", error?.message || error);
    }
  }
  return { accepted: memories.length, skipped, memories };
}
