// Harness memory entries: normalize the memory writes a harness (pi) reports
// into agentMemories rows. Kept pure (no DB, no HTTP) so the route and the
// extension share one mapping definition (Constitution IV).
//
// Entry contract (payload from extensions/pi/memory-ingest.ts):
//   { kind: "memory_write", target: "long_term"|"daily", mode?, date?, content }
//   { kind: "scratchpad", action: "add"|"done"|"undo"|"clear_done", content, text? }
//
// Normalized entry (fed to createMemory):
//   { entryKey, type, content, metadata }

import { createHash } from "node:crypto";
import { redact } from "./evaluate.js";

export const HARNESS_ENTRY_LIMIT = 50;
export const HARNESS_CONTENT_MAX = 8000;

// One place for the kind → AgentMemory.type mapping (Constitution IV).
export const ENTRY_TYPE_MAP = {
  "memory_write:long_term": "semantic",
  "memory_write:daily": "episodic",
  scratchpad: "working",
};

const MEMORY_TARGETS = new Set(["long_term", "daily"]);
const SCRATCHPAD_ACTIONS = new Set(["add", "done", "undo", "clear_done"]);

export function entryKeyOf({ sessionId, toolCallId, index, kind }) {
  // A tool call id identifies the write itself; without one, fall back to the
  // request index so two identical writes in one batch still stay distinct.
  const id = toolCallId ?? `#${index}`;
  return createHash("sha256")
    .update(`${sessionId}|${id}|${kind}`)
    .digest("hex")
    .slice(0, 16);
}

const str = (v, n) => {
  if (typeof v === "string") return n ? v.slice(0, n) : v;
  if (v == null) return "";
  try { return (n ? JSON.stringify(v).slice(0, n) : JSON.stringify(v)); } catch { return ""; }
};

export function entryType(kind, target) {
  return ENTRY_TYPE_MAP[kind === "memory_write" ? `${kind}:${target}` : kind] || null;
}

export function normalizeEntry(raw, { sessionId, harness, index }) {
  if (!raw || typeof raw !== "object") return null;
  const kind = raw.kind;
  let target;
  let action;
  if (kind === "memory_write") {
    target = raw.target;
    if (!MEMORY_TARGETS.has(target)) return null;
  } else if (kind === "scratchpad") {
    action = raw.action;
    if (!SCRATCHPAD_ACTIONS.has(action)) return null;
  } else {
    return null;
  }

  const type = entryType(kind, target);
  if (!type) return null;

  const cleaned = redact(str(raw.content)).trim();
  if (!cleaned) return null;
  const content = cleaned.slice(0, HARNESS_CONTENT_MAX);
  const truncated = cleaned.length > HARNESS_CONTENT_MAX;

  const entryKey = entryKeyOf({ sessionId, toolCallId: raw.toolCallId, index, kind });
  const metadata = {
    source: "harness",
    kind,
    sessionId,
    harness,
    entryKey,
    // Explicit approved: createMemory merges { status: "approved", ...metadata },
    // and the Jev evaluator writes candidates under the same table.
    status: "approved",
  };
  if (kind === "memory_write") {
    metadata.target = target;
    if (raw.mode) metadata.mode = raw.mode;
    if (target === "daily") metadata.date = typeof raw.date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(raw.date) ? raw.date : undefined;
    if (metadata.date === undefined) delete metadata.date;
  } else {
    metadata.action = action;
    if (raw.text) metadata.text = str(raw.text, 500);
  }
  if (truncated) metadata.truncated = true;

  return { entryKey, type, content, metadata };
}

// Keep the first entry per key inside one batch: retries of the same tool call
// must not race the unique index against each other.
export function groupEntriesByKey(entries) {
  const seen = new Set();
  const out = [];
  for (const e of entries) {
    if (!e || seen.has(e.entryKey)) continue;
    seen.add(e.entryKey);
    out.push(e);
  }
  return out;
}

export function isUniqueViolation(err) {
  const code = err?.code || err?.errno;
  const msg = String(err?.message || "");
  return code === "23505" || code === 23505 || /UNIQUE constraint failed/i.test(msg) || /duplicate key value/i.test(msg);
}
