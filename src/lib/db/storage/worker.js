import { drainAllObservability } from "./observabilityQueue.js";
import { flushOutbox } from "./outbox.js";
import { archiveEnabled, runArchiveJob } from "./archiveWorker.js";
import { backupEnabled, runBackupJob } from "./backupWorker.js";

const ARCHIVE_INTERVAL_MS = Math.max(60_000, Number(process.env.SUPABASE_ARCHIVE_INTERVAL_MS || 6 * 3600 * 1000));
const BACKUP_INTERVAL_MS = Math.max(60_000, Number(process.env.SUPABASE_BACKUP_INTERVAL_MS || 24 * 3600 * 1000));

const state = globalThis.__storageWorker || (globalThis.__storageWorker = {
  timer: null,
  running: false,
  lastArchiveAt: 0,
  lastBackupAt: 0,
});

export async function runStorageWorkerTick() {
  if (state.running) return { skipped: true };
  state.running = true;
  try {
    const drained = await drainAllObservability();
    const outbox = await flushOutbox();

    // Spec 052: optional low-frequency archive/backup ticks (fail-open, gated by env flags)
    const now = Date.now();
    if (archiveEnabled() && now - state.lastArchiveAt >= ARCHIVE_INTERVAL_MS) {
      state.lastArchiveAt = now;
      runArchiveJob().catch(() => {});
    }
    if (backupEnabled() && now - state.lastBackupAt >= BACKUP_INTERVAL_MS) {
      state.lastBackupAt = now;
      runBackupJob().catch(() => {});
    }

    return { drained, ...outbox };
  } finally {
    state.running = false;
  }
}

export function startStorageWorker() {
  if (state.timer) return;
  const interval = Math.max(500, Number(process.env.STORAGE_WORKER_INTERVAL_MS || 2000));
  state.timer = setInterval(() => { runStorageWorkerTick().catch(() => {}); }, interval);
  state.timer.unref?.();
}

export function stopStorageWorker() {
  if (state.timer) clearInterval(state.timer);
  state.timer = null;
}
