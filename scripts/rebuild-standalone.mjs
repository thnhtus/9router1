#!/usr/bin/env node
import { execSync, spawn } from "node:child_process";
import os from "node:os";
import path from "node:path";

const PORT = process.env.PORT || "20128";
const HOSTNAME = process.env.HOSTNAME || "127.0.0.1";
const DATA_DIR = process.env.DATA_DIR || path.join(os.homedir(), ".9router-dev");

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

async function main() {
  // 1. Build first so the running server stays alive if the build fails.
  console.log("[rebuild:standalone] Running npm run build...");
  execSync("npm run build", { stdio: "inherit" });

  // 2. Stop existing server on target port.
  await stopExistingServer(PORT);

  // 3. Start standalone server in foreground so logs stream directly.
  console.log(`[rebuild:standalone] Starting standalone server on http://${HOSTNAME}:${PORT} (DATA_DIR=${DATA_DIR})...`);
  const child = spawn(process.execPath, [".next/standalone/custom-server.js"], {
    stdio: "inherit",
    env: {
      ...process.env,
      DATA_DIR,
      PORT,
      HOSTNAME,
    },
  });

  const forward = (signal) => {
    try {
      child.kill(signal);
    } catch {}
  };
  process.on("SIGINT", () => forward("SIGINT"));
  process.on("SIGTERM", () => forward("SIGTERM"));

  child.on("exit", (code, signal) => {
    if (signal) process.kill(process.pid, signal);
    process.exit(code ?? 0);
  });
}

main().catch((err) => {
  console.error("[rebuild:standalone] Failed:", err?.message || err);
  process.exit(1);
});
