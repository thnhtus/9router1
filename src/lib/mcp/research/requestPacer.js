// Serializes requests per upstream source so concurrent tool calls stay under
// rate limits (ported from Companion-Inc/feynman, MIT License).

export function createRequestPacer() {
  let queue = Promise.resolve();
  let lastStartedAt = Number.NEGATIVE_INFINITY;
  return (minGapMs, run) => {
    const next = queue.then(async () => {
      const wait = lastStartedAt + minGapMs - Date.now();
      if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
      lastStartedAt = Date.now();
      return run();
    });
    queue = next.catch(() => {});
    return next;
  };
}
