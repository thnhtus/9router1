#!/usr/bin/env node
// CLI tool for Supabase Free Tier Storage archive & backup (spec 052).
// Usage:
//   node scripts/archive-to-supabase-storage.mjs --dry-run [--entity requestDetails] [--json]
//   node scripts/archive-to-supabase-storage.mjs --archive [--entity requestDetails] [--json]
//   node scripts/archive-to-supabase-storage.mjs --list [--entity requestDetails] [--json]
//   node scripts/archive-to-supabase-storage.mjs --restore <objectPath> [--out file.jsonl]
//   node scripts/archive-to-supabase-storage.mjs --backup [--dry-run] [--json]

import fs from "node:fs";
import path from "node:path";
import { register } from "node:module";
import { pathToFileURL } from "node:url";

// Load .env / .env.local without overwriting existing env vars
function loadEnv(file) {
  if (!fs.existsSync(file)) return;
  for (const line of fs.readFileSync(file, "utf8").split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (m && !process.env[m[1]]) process.env[m[1]] = m[2].replace(/^"|"$/g, "");
  }
}
loadEnv(path.join(process.cwd(), ".env"));
loadEnv(path.join(process.cwd(), ".env.local"));

// Support Next.js `@/` and `open-sse/` path aliases when running directly under plain Node.js
const srcRootUrl = pathToFileURL(path.join(process.cwd(), "src") + path.sep).href;
const openSseRootUrl = pathToFileURL(path.join(process.cwd(), "open-sse") + path.sep).href;
register(
  `data:text/javascript,${encodeURIComponent(`
    export async function resolve(specifier, context, nextResolve) {
      let target = null;
      if (specifier.startsWith("@/")) {
        target = ${JSON.stringify(srcRootUrl)} + specifier.slice(2);
      } else if (specifier.startsWith("open-sse/")) {
        target = ${JSON.stringify(openSseRootUrl)} + specifier.slice("open-sse/".length);
      }
      if (target) {
        try { return await nextResolve(target, context); } catch {}
        try { return await nextResolve(target + ".js", context); } catch {}
        return await nextResolve(target + "/index.js", context);
      }
      return nextResolve(specifier, context);
    }
  `)}`
);

const { ARCHIVABLE_ENTITIES, runArchiveJob, restoreArchive } = await import(
  "../src/lib/db/storage/archiveWorker.js"
);
const { runBackupJob } = await import("../src/lib/db/storage/backupWorker.js");
const { listArchives } = await import("../src/lib/db/storage/archiveManifest.js");

function parseArgs(argv) {
  const args = {
    dryRun: false,
    archive: false,
    list: false,
    backup: false,
    restore: null,
    entity: null,
    out: null,
    json: false,
    force: false,
    afterDays: undefined,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--dry-run") args.dryRun = true;
    else if (a === "--archive") args.archive = true;
    else if (a === "--list") args.list = true;
    else if (a === "--backup") args.backup = true;
    else if (a === "--json") args.json = true;
    else if (a === "--force") args.force = true;
    else if (a === "--restore") args.restore = argv[++i];
    else if (a === "--entity") args.entity = argv[++i];
    else if (a === "--out") args.out = argv[++i];
    else if (a === "--after-days") args.afterDays = Number(argv[++i]);
  }
  return args;
}

function print(data, asJson) {
  if (asJson) {
    console.log(JSON.stringify(data, null, 2));
  } else {
    console.log(data);
  }
}

async function main() {
  const args = parseArgs(process.argv.slice(2));

  if (args.list) {
    const items = await listArchives({ entity: args.entity || null, limit: 100 });
    if (args.json) {
      print({ ok: true, count: items.length, items }, true);
    } else {
      console.log(`Found ${items.length} archived/backup object(s):`);
      for (const it of items) {
        console.log(
          `  [${it.bucket}] ${it.objectPath} | entity=${it.entity} rows=${it.rowCount} gz=${it.gzBytes}B raw=${it.rawBytes}B pruned=${it.localPruned} enc=${it.encrypted} redacted=${it.redacted}`
        );
      }
    }
    return;
  }

  if (args.restore) {
    const res = await restoreArchive(args.restore);
    if (!res) {
      console.error(`Archive object not found: ${args.restore}`);
      process.exitCode = 1;
      return;
    }
    if (args.out) {
      const lines = res.rows.map((r) => JSON.stringify(r)).join("\n") + "\n";
      fs.writeFileSync(args.out, lines, "utf8");
      print({ ok: true, objectPath: res.objectPath, rowCount: res.rowCount, out: args.out }, args.json);
    } else {
      print(
        args.json
          ? { ok: true, objectPath: res.objectPath, rowCount: res.rowCount, sha256: res.sha256, gzBytes: res.gzBytes }
          : `Restored ${res.rowCount} row(s) from ${res.objectPath} (sha256=${res.sha256})`,
        args.json
      );
    }
    return;
  }

  if (args.backup) {
    const res = await runBackupJob({ dryRun: args.dryRun, force: args.force || args.dryRun });
    print(res, args.json);
    if (!res.ok) process.exitCode = 1;
    return;
  }

  if (args.archive || args.dryRun) {
    const entities = args.entity ? [args.entity] : Object.keys(ARCHIVABLE_ENTITIES);
    for (const e of entities) {
      if (!ARCHIVABLE_ENTITIES[e]) {
        console.error(`Unknown entity: ${e}. Allowed: ${Object.keys(ARCHIVABLE_ENTITIES).join(", ")}`);
        process.exitCode = 1;
        return;
      }
    }
    const res = await runArchiveJob({
      entities,
      dryRun: args.dryRun,
      force: args.force || args.dryRun,
      afterDays: args.afterDays,
    });
    print(res, args.json);
    if (!res.ok && !res.skipped) process.exitCode = 1;
    return;
  }

  console.log(
    "Usage: node scripts/archive-to-supabase-storage.mjs [--dry-run | --archive | --list | --restore <path> | --backup] [--entity <name>] [--after-days N] [--out file] [--force] [--json]"
  );
}

main().catch((err) => {
  console.error(err?.message || err);
  process.exitCode = 1;
});
