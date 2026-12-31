#!/usr/bin/env node
import { execSync, spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const PORT = process.env.PORT || "20128";
const HOSTNAME = process.env.HOSTNAME || "127.0.0.1";
const DATA_DIR = process.env.DATA_DIR || path.join(os.homedir(), ".9router-dev");
const LOG_FILE = process.env.STANDALONE_LOG || "/tmp/9router1-standalone.log";
const HEALTH_URL = `http://${HOSTNAME}:${PORT}/dashboard/providers/claude`;

function getListeningPids(port) {
  try {
    const out = execSync(`lsof -tiTCP:${port} -sTCP:LISTEN`, { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
    return out
      .split(/\s+/)
      .map((s) => Number(s.trim()))
      .filter((n) => Number.isInteger(n) && n > 0);
  } catch {
    return [];
  }
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function stopExistingServer(port) {
  const pids = getListeningPids(port);
  if (pids.length === 0) {
    console.log(`[rebuild:standalone] No process listening on port ${port}`);
    return;
  }

  console.log(`[rebuild:standalone] Stopping PID(s) on port ${port}: ${pids.join(", ")}`);
  for (const pid of pids) {
    try {
      process.kill(pid, "SIGTERM");
    } catch {}
  }

  const deadline = Date.now() + 10000;
  while (Date.now() < deadline) {
    if (getListeningPids(port).length === 0) return;
    await sleep(300);
  }

  const remaining = getListeningPids(port);
  if (remaining.length > 0) {
    console.log(`[rebuild:standalone] Force-killing remaining PID(s): ${remaining.join(", ")}`);
    for (const pid of remaining) {
      try {
        process.kill(pid, "SIGKILL");
      } catch {}
    }
    await sleep(500);
  }
}

async function waitForHealth(port, url) {
  const deadline = Date.now() + 15000;
  while (Date.now() < deadline) {
    const pids = getListeningPids(port);
    if (pids.length > 0) {
      try {
        const res = await fetch(url, { redirect: "manual" });
        return { ok: res.status === 200 || res.status === 307, status: res.status, pids };
      } catch {}
    }
    await sleep(500);
  }
  return { ok: false, status: null, pids: getListeningPids(port) };
}

async function main() {
  // 1. Build first so the running server stays alive if the build fails.
  console.log("[rebuild:standalone] Running npm run build...");
  execSync("npm run build", { stdio: "inherit" });

  // 2. Stop existing server on target port.
  await stopExistingServer(PORT);

  // 3. Start standalone server detached.
  const outFd = fs.openSync(LOG_FILE, "a");
  const child = spawn(process.execPath, [".next/standalone/custom-server.js"], {
    detached: true,
    stdio: ["ignore", outFd, outFd],
    env: {
      ...process.env,
      DATA_DIR,
      PORT,
      HOSTNAME,
    },
  });
  child.unref();
  fs.closeSync(outFd);

  console.log(`[rebuild:standalone] Started standalone server (spawned PID ${child.pid}), waiting for http://${HOSTNAME}:${PORT}...`);

  // 4. Verify health.
  const health = await waitForHealth(PORT, HEALTH_URL);
  if (!health.ok) {
    console.error(`[rebuild:standalone] Health check failed (status=${health.status}, pids=${health.pids.join(",") || "none"}). Check ${LOG_FILE}`);
    try {
      const tail = execSync(`tail -n 40 ${LOG_FILE}`, { encoding: "utf8" });
      console.error(tail);
    } catch {}
    process.exit(1);
  }

  console.log(`[rebuild:standalone] Ready! PID=${health.pids.join(",")} URL=http://${HOSTNAME}:${PORT} HTTP=${health.status} LOG=${LOG_FILE}`);
}

main().catch((err) => {
  console.error("[rebuild:standalone] Failed:", err?.message || err);
  process.exit(1);
});
