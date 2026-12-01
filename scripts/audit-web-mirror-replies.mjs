#!/usr/bin/env node
/**
 * Audit what the web mirrors (gemini-web, chatgpt-web, …) actually sent back.
 *
 * Every guard for these providers is written against a phrasing, and the model invents new
 * ones. This script closes that loop: it reads the recorded request/response pairs, keeps the
 * ones where a tool contract was sent, and reports the replies that came back with no tool call
 * — split into the ones the detector already catches and the ones that reached the client.
 *
 * The leaked group is the interesting one: each cluster prints a paste-ready fixture for
 * tests/unit/confused-reply.test.js, so a new phrasing becomes a regression test instead of a
 * bug report.
 *
 * Usage:
 *   node scripts/audit-web-mirror-replies.mjs                # last 24h, human report
 *   node scripts/audit-web-mirror-replies.mjs --hours 168    # last week
 *   node scripts/audit-web-mirror-replies.mjs --json         # machine-readable
 *   DATA_DIR=~/.9router node scripts/audit-web-mirror-replies.mjs
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  WEB_MIRROR_PROVIDERS,
  isConfusedReplyText,
  isNonAnswerReplyText,
  isLeakedToolMarkupText,
} from "../open-sse/services/confusedReply.js";

const args = process.argv.slice(2);
const flag = (name, fallback) => {
  const i = args.indexOf(`--${name}`);
  if (i === -1) return fallback;
  const next = args[i + 1];
  return next && !next.startsWith("--") ? next : true;
};
const HOURS = Number(flag("hours", 24));
const AS_JSON = args.includes("--json");
const LIMIT = Number(flag("limit", 4000));

function resolveDbPath() {
  const dataDir =
    (process.env.DATA_DIR && fs.existsSync(process.env.DATA_DIR) && process.env.DATA_DIR) ||
    path.join(os.homedir(), ".9router");
  for (const candidate of ["db/data.sqlite", "data.sqlite", "db.sqlite"]) {
    const p = path.join(dataDir, candidate);
    if (fs.existsSync(p)) return p;
  }
  throw new Error(`no sqlite database under ${dataDir} (set DATA_DIR)`);
}

async function openReader(dbPath) {
  try {
    const { DatabaseSync } = await import("node:sqlite");
    const db = new DatabaseSync(dbPath, { readOnly: true });
    return { all: (sql) => db.prepare(sql).all() };
  } catch {
    const { createRequire } = await import("node:module");
    const Database = createRequire(import.meta.url)("better-sqlite3");
    const db = new Database(dbPath, { readonly: true, fileMustExist: true });
    return { all: (sql) => db.prepare(sql).all() };
  }
}

// Placeholder the streaming handler writes when a turn produced no content at all. It is not a
// reply the model sent, so counting it as a leaked answer would drown the real clusters.
const NO_CONTENT_PLACEHOLDER = "[Empty streaming response]";

function pickReplyText(data) {
  const response = data?.response;
  if (!response) return "";
  if (response.content === NO_CONTENT_PLACEHOLDER) return "";
  if (typeof response.content === "string") return response.content;
  if (Array.isArray(response.content)) {
    return response.content.map((p) => (typeof p === "string" ? p : p?.text || "")).join("");
  }
  const parts = response?.candidates?.[0]?.content?.parts;
  if (Array.isArray(parts)) return parts.map((p) => (typeof p === "string" ? p : p?.text || "")).join("");
  return "";
}

const hasToolBlock = (t) => typeof t === "string" && (t.includes("<tool") || t.includes("<tool_call"));
const normalise = (t) => String(t || "").trim();

/**
 * The marker is per-request (`#gweb-<nonce>`), and the built prompt is not recorded, so the
 * audit cannot recompute which nonce was asked for. Presence at all is still the signal that
 * matters: a reply carrying a marker proved it received a contract, one without it did not.
 * Fences are stripped first so a reply that merely quotes contract text does not count.
 */
const carriesMarker = (t) => /(?:^|\n)[ \t]*(?:[#>*\-][ \t]*)*(?:\*\*)?[ \t]*#gweb-[a-z0-9]+/i.test(
  String(t || "").replace(/```[\s\S]*?```/g, "").slice(0, 200)
);

/** Cluster key: the opening of the reply without digits/punctuation, plus a length bucket. */
function clusterKey(text) {
  const stem = normalise(text)
    .slice(0, 60)
    .toLowerCase()
    .replace(/[0-9]+/g, "#")
    .replace(/[^\p{L}\s]/gu, "")
    .replace(/\s+/g, " ")
    .trim();
  return `${stem}::${Math.round(normalise(text).length / 150)}`;
}

function classify(text) {
  const t = normalise(text);
  if (!t) return "empty";
  if (hasToolBlock(t)) return "tool-call";
  // The structural pass first: it is what the executor now enforces, so it is the best
  // predictor of whether this reply would reach a client today.
  if (!carriesMarker(t)) return "leaked-unmarked";
  const caught =
    isConfusedReplyText(t) || isLeakedToolMarkupText(t) || isNonAnswerReplyText(t, { hasTools: true });
  return caught ? "caught" : "marked";
}

async function main() {
  const dbPath = resolveDbPath();
  const db = await openReader(dbPath);
  const since = new Date(Date.now() - HOURS * 3600_000).toISOString();
  const mirrorList = [...WEB_MIRROR_PROVIDERS].map((p) => `'${p.replace(/'/g, "''")}'`).join(", ");
  const rows = db.all(
    `SELECT data FROM requestDetails WHERE provider IN (${mirrorList}) AND timestamp >= '${since}' ORDER BY timestamp DESC LIMIT ${LIMIT}`
  );

  const records = [];
  for (const row of rows) {
    let data;
    try {
      data = JSON.parse(row.data);
    } catch {
      continue;
    }
    const tools = data?.request?.tools;
    const hasTools = Array.isArray(tools) && tools.length > 0;
    const text = pickReplyText(data);
    records.push({
      at: data.timestamp,
      provider: data.provider,
      model: data.model,
      status: data.status,
      hasTools,
      chars: normalise(text).length,
      verdict: hasTools ? classify(text) : normalise(text) ? "no-tools" : "empty",
      text: normalise(text),
    });
  }

  const withTools = records.filter((r) => r.hasTools);
  const buckets = new Map();
  for (const r of withTools) {
    if (r.verdict === "tool-call") continue;
    const key = `${r.provider}|${r.verdict}|${clusterKey(r.text)}`;
    const entry = buckets.get(key) ?? {
      provider: r.provider,
      verdict: r.verdict,
      count: 0,
      chars: r.chars,
      sample: r.text,
      models: new Set(),
      last: r.at,
    };
    entry.count += 1;
    entry.models.add(r.model);
    if (String(r.at) > String(entry.last)) entry.last = r.at;
    if (r.text.length < entry.sample.length) entry.sample = r.text;
    buckets.set(key, entry);
  }
  const clusters = [...buckets.values()]
    .map((c) => ({ ...c, models: [...c.models] }))
    .sort((a, b) => Number(b.verdict.startsWith("leaked")) - Number(a.verdict.startsWith("leaked")) || b.count - a.count);

  if (AS_JSON) {
    console.log(JSON.stringify({ dbPath, hours: HOURS, records: records.length, withTools: withTools.length, clusters }, null, 2));
    return;
  }

  const leaked = clusters.filter((c) => c.verdict.startsWith("leaked"));
  console.log(`web-mirror reply audit — ${dbPath}`);
  console.log(`window: last ${HOURS}h   rows: ${records.length}   with tools: ${withTools.length}`);
  const counts = withTools.reduce((acc, r) => ({ ...acc, [r.verdict]: (acc[r.verdict] ?? 0) + 1 }), {});
  console.log(
    `replies: ${Object.entries(counts)
      .map(([k, v]) => `${k}=${v}`)
      .join("  ") || "none"}`
  );
  const leakedTotal = leaked.reduce((n, c) => n + c.count, 0);
  console.log(`\nLEAKED to the client: ${leakedTotal} reply(ies) in ${leaked.length} cluster(s)\n`);

  leaked.forEach((c, i) => {
    console.log(`[${i + 1}] ${c.count}×  ${c.provider}  (${c.models.join(", ")})  ${c.chars} chars  last ${c.last}`);
    console.log(`    ${c.sample.replace(/\s+/g, " ").slice(0, 240)}${c.sample.length > 240 ? "…" : ""}`);
    console.log("    fixture:");
    console.log(`      export const LIVE_${c.provider.replace(/[^a-z]/gi, "_").toUpperCase()}_${i + 1} = ${JSON.stringify(c.sample.slice(0, 900))};`);
    console.log("");
  });
  if (leaked.length === 0) {
    console.log("Nothing leaked in this window. Widen it with --hours 168 to build a regression corpus.");
  }
  const caught = clusters.filter((c) => c.verdict === "caught");
  if (caught.length) {
    console.log(`\ncaught by an existing detector: ${caught.reduce((n, c) => n + c.count, 0)} reply(ies) in ${caught.length} cluster(s) — no action.`);
  }
}

main().catch((error) => {
  console.error(`audit failed: ${error?.message || error}`);
  process.exitCode = 1;
});
