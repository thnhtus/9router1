// Optional Cloudflare D1 HTTP REST client for Tier 1 lightweight offload.
// Fail-open: callers must handle errors and fall back to SQLite/outbox.
//
// Env:
//   CLOUDFLARE_ACCOUNT_ID
//   CLOUDFLARE_D1_DATABASE_ID
//   CLOUDFLARE_API_TOKEN

const DEFAULT_TIMEOUT_MS = 15_000;

function envAccountId() {
  return String(process.env.CLOUDFLARE_ACCOUNT_ID || "").trim();
}

function envDatabaseId() {
  return String(process.env.CLOUDFLARE_D1_DATABASE_ID || "").trim();
}

function envApiToken() {
  return String(process.env.CLOUDFLARE_API_TOKEN || "").trim();
}

export function d1Enabled() {
  return Boolean(envAccountId() && envDatabaseId() && envApiToken());
}

export function d1QueryUrl() {
  return `https://api.cloudflare.com/client/v4/accounts/${envAccountId()}/d1/database/${envDatabaseId()}/query`;
}

/**
 * Execute a parameterized SQL statement against Cloudflare D1 REST API.
 * Returns the first statement result object `{ results, success, meta }`,
 * or `null` when D1 is not configured.
 */
export async function d1Query(sql, params = []) {
  if (!d1Enabled()) return null;
  const timeoutMs = Math.max(3000, Number(process.env.CLOUDFLARE_D1_TIMEOUT_MS || DEFAULT_TIMEOUT_MS));
  const res = await fetch(d1QueryUrl(), {
    method: "POST",
    headers: {
      Authorization: `Bearer ${envApiToken()}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      sql: String(sql),
      params: Array.isArray(params) ? params : [],
    }),
    signal: AbortSignal.timeout(timeoutMs),
  });

  if (!res.ok) {
    const text = (await res.text().catch(() => "")).slice(0, 200);
    const err = new Error(`Cloudflare D1 HTTP ${res.status}: ${text}`);
    err.status = res.status;
    throw err;
  }

  const body = await res.json();
  if (!body?.success) {
    const msg = body?.errors?.[0]?.message || "unknown D1 API error";
    const err = new Error(`Cloudflare D1 query failed: ${msg}`);
    err.status = Number(body?.errors?.[0]?.code) || 0;
    throw err;
  }

  return body.result?.[0] || { results: [], success: true, meta: {} };
}

export function getD1Health() {
  return {
    enabled: d1Enabled(),
    configured: d1Enabled(),
  };
}

const d1Rest = { d1Enabled, d1QueryUrl, d1Query, getD1Health };
export default d1Rest;
