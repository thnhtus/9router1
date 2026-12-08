#!/usr/bin/env node
/**
 * Quota coverage check (specs/006-quota-tracker-expansion, task T016).
 *
 * Two-way check between the recorded inventory and what the live server reports:
 *   1. every provider id in `docs/quota-tracker-active-inventory.json` resolves
 *   2. no id outside that inventory appears
 *
 * Exits non-zero on any unknown or uncovered id.
 *
 * Usage:
 *   node scripts/quota-coverage-check.mjs                       # inventory ↔ registry only
 *   node scripts/quota-coverage-check.mjs --base http://127.0.0.1:20128
 *   node scripts/quota-coverage-check.mjs --json
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import REGISTRY from "../open-sse/providers/registry/index.js";
import {
  activeProviderIds,
  resolveQuotaSource,
  QUOTA_SOURCE,
} from "../open-sse/services/quotaSources.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const INVENTORY_PATH = path.join(ROOT, "docs/quota-tracker-active-inventory.json");

const args = process.argv.slice(2);
const jsonOut = args.includes("--json");
const baseIdx = args.indexOf("--base");
const BASE = baseIdx >= 0 ? args[baseIdx + 1] : null;
const TIMEOUT_MS = 10_000;

function fail(message) {
  console.error(`✖ ${message}`);
  process.exitCode = 1;
}

function loadInventory() {
  if (!fs.existsSync(INVENTORY_PATH)) {
    fail(`inventory not found: ${path.relative(ROOT, INVENTORY_PATH)}`);
    return null;
  }
  try {
    const parsed = JSON.parse(fs.readFileSync(INVENTORY_PATH, "utf8"));
    if (!Array.isArray(parsed.active)) {
      fail("inventory has no `active` array");
      return null;
    }
    return parsed;
  } catch (error) {
    fail(`inventory is not valid JSON: ${error.message}`);
    return null;
  }
}

/** In-memory two-way comparison: registry active set ↔ inventory active set. */
function checkRegistryVsInventory(inventory) {
  const result = { unknown: [], uncovered: [], counts: {} };

  const registryIds = new Set(activeProviderIds());
  const inventoryIds = new Set(inventory.active.map((entry) => entry.id));

  result.counts.registry = registryIds.size;
  result.counts.inventory = inventoryIds.size;

  for (const id of inventoryIds) {
    if (!registryIds.has(id)) result.unknown.push(id);
  }
  for (const id of registryIds) {
    if (!inventoryIds.has(id)) result.uncovered.push(id);
  }

  // Every inventory id must resolve to a source, and the recorded source must
  // still agree with the live flags (catches a flag flipped without re-running
  // the inventory generator).
  result.drifted = [];
  const byId = new Map(REGISTRY.map((entry) => [entry.id, entry]));
  for (const entry of inventory.active) {
    const live = resolveQuotaSource(entry.id).source;
    if (!byId.has(entry.id)) continue;
    // Prefer the explicitly recorded source (generators may emit it); the
    // handler+flag heuristic stays as the fallback for older inventory files.
    const recorded =
      entry.usageSource ||
      (entry.hasHandler && entry.hasFlag
        ? QUOTA_SOURCE.ACCOUNT_QUOTA
        : QUOTA_SOURCE.UNAVAILABLE);
    if (live !== recorded) {
      result.drifted.push({ id: entry.id, live, recorded });
    }
  }

  return result;
}

async function fetchJson(url) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const res = await fetch(url, { signal: controller.signal });
    const text = await res.text();
    let body;
    try {
      body = JSON.parse(text);
    } catch {
      throw new Error(`non-JSON response (${res.status}): ${text.slice(0, 120)}`);
    }
    return { status: res.status, body };
  } finally {
    clearTimeout(timer);
  }
}

/** Live check: /api/providers/client must label every connection it returns, and
 *  /api/usage/<id> must answer with the contract envelope (never a bare message). */
async function checkLive(base, inventory) {
  const result = { providerClient: null, samples: [], problems: [] };
  const root = base.replace(/\/$/, "");

  let client;
  try {
    client = await fetchJson(`${root}/api/providers/client?pageSize=500`);
  } catch (error) {
    result.problems.push(`/api/providers/client unreachable: ${error.message}`);
    return result;
  }

  const connections = Array.isArray(client.body?.connections) ? client.body.connections : [];
  const unlabelled = connections.filter((conn) => typeof conn.usageSource !== "string");
  result.providerClient = {
    status: client.status,
    connections: connections.length,
    providerOptions: Array.isArray(client.body?.providerOptions)
      ? client.body.providerOptions.length
      : 0,
    totals: client.body?.totals ?? null,
    unlabelled: unlabelled.length,
  };
  if (client.status !== 200) {
    result.problems.push(`/api/providers/client returned ${client.status}`);
  }
  if (unlabelled.length > 0) {
    result.problems.push(
      `${unlabelled.length} connection(s) missing usageSource: ${unlabelled
        .slice(0, 5)
        .map((c) => `${c.provider}/${c.id}`)
        .join(", ")}`,
    );
  }

  const ids = new Set(inventory.active.map((entry) => entry.id));
  const offInventory = [...new Set(connections.map((c) => c.provider))].filter((p) => !ids.has(p));
  if (offInventory.length > 0) {
    result.problems.push(
      `${offInventory.length} provider(s) served but absent from inventory: ${offInventory.slice(0, 5).join(", ")}`,
    );
  }

  // Sample a few real connections so the envelope contract is exercised in
  // both states (supported and unavailable) without pinging every provider.
  const supported = connections.filter((c) => c.usageSource === QUOTA_SOURCE.ACCOUNT_QUOTA);
  const unavailable = connections.filter((c) => c.usageSource === QUOTA_SOURCE.UNAVAILABLE);
  const picks = [...supported.slice(0, 3), ...unavailable.slice(0, 2)];

  for (const conn of picks) {
    let body;
    try {
      ({ body } = await fetchJson(`${root}/api/usage/${encodeURIComponent(conn.id)}`));
    } catch (error) {
      result.problems.push(`/api/usage/${conn.id} unreachable: ${error.message}`);
      continue;
    }
    const shaped =
      typeof body?.supported === "boolean" &&
      typeof body?.source === "string" &&
      typeof body?.updatedAt === "string" &&
      body?.quotas !== null &&
      typeof body?.quotas === "object" &&
      !Array.isArray(body?.quotas);
    const reasonOk = body?.supported === false ? typeof body?.reason === "string" : true;
    if (!shaped || !reasonOk) {
      result.problems.push(`/api/usage/${conn.id} (${conn.provider}) violated the envelope contract`);
    }
    result.samples.push({
      provider: conn.provider,
      connectionId: conn.id,
      usageSource: conn.usageSource,
      supported: body?.supported ?? null,
      source: body?.source ?? null,
      reason: body?.reason ?? null,
      errorCode: body?.errorCode ?? null,
      quotaNames: Object.keys(body?.quotas ?? {}),
    });
  }

  return result;
}

async function main() {
  const inventory = loadInventory();
  if (!inventory) return;

  const staticCheck = checkRegistryVsInventory(inventory);
  const report = { inventory: path.relative(ROOT, INVENTORY_PATH), static: staticCheck };

  if (staticCheck.unknown.length > 0) {
    fail(
      `${staticCheck.unknown.length} inventory id(s) not in the active registry: ${staticCheck.unknown.slice(0, 10).join(", ")}`,
    );
  }
  if (staticCheck.uncovered.length > 0) {
    fail(
      `${staticCheck.uncovered.length} active provider(s) missing from inventory: ${staticCheck.uncovered.slice(0, 10).join(", ")}`,
    );
  }
  for (const item of staticCheck.drifted) {
    fail(`source drift for ${item.id}: registry says ${item.live}, inventory says ${item.recorded}`);
  }

  if (BASE) {
    report.live = await checkLive(BASE, inventory);
    for (const problem of report.live.problems) fail(problem);
  }

  if (jsonOut) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    const supportedCount = inventory.active.filter((e) => e.hasHandler && e.hasFlag).length;
    console.log(`inventory: ${report.inventory}`);
    console.log(
      `static: registry ${staticCheck.counts.registry} / inventory ${staticCheck.counts.inventory} ` +
        `(${supportedCount} supported, ${staticCheck.counts.inventory - supportedCount} unsupported)`,
    );
    console.log(
      `static: unknown ${staticCheck.unknown.length}, uncovered ${staticCheck.uncovered.length}, drifted ${staticCheck.drifted.length}`,
    );
    if (report.live) {
      const pc = report.live.providerClient;
      console.log(
        `live: /api/providers/client ${pc?.status ?? "n/a"} — ${pc?.connections ?? 0} connection(s), ` +
          `${pc?.providerOptions ?? 0} provider option(s), ${pc?.unlabelled ?? 0} unlabelled`,
      );
      for (const sample of report.live.samples) {
        console.log(
          `live: ${sample.provider} → supported=${sample.supported} source=${sample.source}` +
            `${sample.reason ? ` reason=${sample.reason}` : ""}` +
            `${sample.errorCode ? ` errorCode=${sample.errorCode}` : ""}` +
            `${sample.quotaNames.length ? ` quotas=[${sample.quotaNames.join("|")}]` : ""}`,
        );
      }
      console.log(`live: ${report.live.problems.length} problem(s)`);
    }
  }

  if (process.exitCode) {
    console.error("✖ quota coverage check FAILED");
  } else {
    console.log("✔ quota coverage check passed");
  }
}

main().catch((error) => {
  console.error(`✖ quota coverage check crashed: ${error.message}`);
  process.exit(1);
});
