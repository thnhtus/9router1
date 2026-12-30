// Spaces out NCBI E-utilities / PMC request starts to stay under NCBI rate
// limits (3 req/s anonymous, 10 req/s with NCBI_API_KEY).
// Ported from Companion-Inc/feynman (MIT License).

const ANONYMOUS_MIN_GAP_MS = 500;
const API_KEY_MIN_GAP_MS = 125;
const NCBI_HOSTS = new Set(["eutils.ncbi.nlm.nih.gov", "pmc.ncbi.nlm.nih.gov"]);

let chain = Promise.resolve();
let lastStartedAt = Number.NEGATIVE_INFINITY;

function minGapMs(url) {
  const rawOverride = process.env.NCBI_MIN_REQUEST_GAP_MS?.trim();
  const override = rawOverride ? Number(rawOverride) : Number.NaN;
  if (Number.isFinite(override) && override >= 0) return override;
  return url.searchParams.has("api_key") ? API_KEY_MIN_GAP_MS : ANONYMOUS_MIN_GAP_MS;
}

export function withNcbiRateLimit(url, start) {
  if (!NCBI_HOSTS.has(url.hostname)) return start();
  const slot = chain.then(async () => {
    const wait = lastStartedAt + minGapMs(url) - performance.now();
    if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
    lastStartedAt = performance.now();
  });
  chain = slot;
  return slot.then(start);
}

export function resetNcbiRateLimitForTests() {
  chain = Promise.resolve();
  lastStartedAt = Number.NEGATIVE_INFINITY;
}
