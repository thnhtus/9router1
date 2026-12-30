export class ObservabilityQueue {
  constructor({ capacity = 500, retryMs = 2000, autoDrain = true } = {}) {
    this.capacity = Math.max(1, Number(capacity) || 500);
    this.retryMs = Number(retryMs) || 2000;
    this.autoDrain = autoDrain;
    this.items = [];
    this.timer = null;
    this.draining = false;
    this.fallbackCount = 0;
    this.lastError = null;
  }

  get depth() {
    return this.items.length;
  }

  enqueue(payload, sender) {
    if (typeof sender !== "function") return false;
    if (this.items.length >= this.capacity) {
      this.items.shift(); // bounded memory: drop oldest
    }
    this.items.push({ payload, sender });
    this.schedule();
    return true;
  }

  schedule() {
    if (!this.autoDrain || this.timer || this.draining || !this.items.length) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      this.drain().catch(() => {});
    }, this.retryMs);
    this.timer.unref?.();
  }

  async drain() {
    if (this.draining) return 0;
    this.draining = true;
    let sent = 0;
    try {
      while (this.items.length) {
        const item = this.items[0];
        try {
          await item.sender(item.payload);
          this.items.shift();
          sent++;
          this.lastError = null;
        } catch (err) {
          this.lastError = String(err?.message || err || "unknown error").slice(0, 300);
          this.fallbackCount++;
          break;
        }
      }
    } finally {
      this.draining = false;
      if (this.items.length) this.schedule();
    }
    return sent;
  }

  clear() {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.items.length = 0;
  }
}

const registry = (globalThis.__storageObservabilityQueues ||= new Map());

export function getQueue(entity) {
  if (!registry.has(entity)) {
    const cap = Number(process.env.STORAGE_QUEUE_CAPACITY || 500);
    const retry = Number(process.env.STORAGE_QUEUE_RETRY_MS || 2000);
    registry.set(entity, new ObservabilityQueue({ capacity: cap, retryMs: retry }));
  }
  return registry.get(entity);
}

export function enqueueObservability(entity, payload, sender) {
  return getQueue(entity).enqueue(payload, sender);
}

export async function drainObservability(entity) {
  return getQueue(entity).drain();
}

export async function drainAllObservability() {
  let total = 0;
  for (const entity of registry.keys()) total += await getQueue(entity).drain();
  return total;
}

export function observabilityStats(entity) {
  const q = entity ? registry.get(entity) : null;
  if (!q) return { queueDepth: 0, queueCapacity: 0, queueFallbackCount: 0, queueLastError: null };
  return { queueDepth: q.depth, queueCapacity: q.capacity, queueFallbackCount: q.fallbackCount, queueLastError: q.lastError };
}

export function resetQueues() {
  for (const q of registry.values()) q.clear();
  registry.clear();
}
