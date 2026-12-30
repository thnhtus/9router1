// AES-256-GCM encryption + masking + redaction for MCP Hub server secrets (env vars & HTTP headers).
// Secrets are never returned unmasked to dashboard clients and are scrubbed from error/stderr logs.

import crypto from "node:crypto";
import { createRequire } from "node:module";

const ALGO = "aes-256-gcm";
const SALT = "9r-mcp-secrets-v1";
const MIN_REDACT_LEN = 8;

const require = createRequire(import.meta.url);

const keyCache = new Map();

function getMachineIdSafe() {
  try {
    const { machineIdSync } = require("node-machine-id");
    return String(machineIdSync() || "");
  } catch {
    return "";
  }
}

function getSecretCandidates() {
  const candidates = [
    process.env.API_KEY_SECRET,
    process.env.JWT_SECRET,
    getMachineIdSafe(),
    "9router-local-fallback",
  ];
  const unique = [];
  for (const c of candidates) {
    if (typeof c === "string" && c.length > 0 && !unique.includes(c)) {
      unique.push(c);
    }
  }
  return unique.length > 0 ? unique : ["9router-local-fallback"];
}

function deriveKey(overrideSecret) {
  const secretBase = overrideSecret !== undefined ? String(overrideSecret) : getSecretCandidates()[0];
  let key = keyCache.get(secretBase);
  if (!key) {
    key = crypto.scryptSync(secretBase, SALT, 32);
    // Keep cache bounded in case callers pass varying overrideSecret values
    if (keyCache.size >= 32) keyCache.clear();
    keyCache.set(secretBase, key);
  }
  return key;
}

export function normalizeSecretsObject(secrets) {
  const out = { env: {}, headers: {} };
  if (!secrets || typeof secrets !== "object") return out;
  if (secrets.env && typeof secrets.env === "object" && !Array.isArray(secrets.env)) {
    for (const [k, v] of Object.entries(secrets.env)) {
      if (typeof k === "string" && k.trim() && typeof v === "string" && v.length > 0) {
        out.env[k.trim()] = v;
      }
    }
  }
  if (secrets.headers && typeof secrets.headers === "object" && !Array.isArray(secrets.headers)) {
    for (const [k, v] of Object.entries(secrets.headers)) {
      if (typeof k === "string" && k.trim() && typeof v === "string" && v.length > 0) {
        out.headers[k.trim()] = v;
      }
    }
  }
  return out;
}

export function encryptJsonBlob(obj, overrideSecret) {
  if (!obj || typeof obj !== "object") return null;
  const key = deriveKey(overrideSecret);
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv(ALGO, key, iv);
  const plaintext = JSON.stringify(obj);
  const encrypted = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `v1:${iv.toString("hex")}:${tag.toString("hex")}:${encrypted.toString("hex")}`;
}

function decryptWithKey(ivHex, tagHex, dataHex, key) {
  const decipher = crypto.createDecipheriv(ALGO, key, Buffer.from(ivHex, "hex"));
  decipher.setAuthTag(Buffer.from(tagHex, "hex"));
  const decrypted = Buffer.concat([
    decipher.update(Buffer.from(dataHex, "hex")),
    decipher.final(),
  ]).toString("utf8");
  const parsed = JSON.parse(decrypted);
  return parsed && typeof parsed === "object" ? parsed : null;
}

export function decryptJsonBlob(blob, overrideSecret) {
  if (!blob || typeof blob !== "string") return null;
  const parts = blob.split(":");
  const [ivHex, tagHex, dataHex] = parts[0] === "v1" ? parts.slice(1) : parts;
  if (!ivHex || !tagHex || !dataHex) return null;

  if (overrideSecret !== undefined) {
    try {
      return decryptWithKey(ivHex, tagHex, dataHex, deriveKey(overrideSecret));
    } catch {
      return null;
    }
  }

  // Try all host/env fallback tiers so secrets saved before API_KEY_SECRET/JWT_SECRET
  // were added to env remain readable without losing auth headers.
  for (const candidate of getSecretCandidates()) {
    try {
      const parsed = decryptWithKey(ivHex, tagHex, dataHex, deriveKey(candidate));
      if (parsed) return parsed;
    } catch {
      // Try next candidate
    }
  }
  return null;
}

export function encryptSecrets(secrets, overrideSecret) {
  const normalized = normalizeSecretsObject(secrets);
  if (Object.keys(normalized.env).length === 0 && Object.keys(normalized.headers).length === 0) {
    return null;
  }
  return encryptJsonBlob(normalized, overrideSecret);
}

export function decryptSecrets(blob, overrideSecret) {
  const parsed = decryptJsonBlob(blob, overrideSecret);
  return parsed ? normalizeSecretsObject(parsed) : { env: {}, headers: {} };
}

/**
 * Merge incoming patch into existing decrypted secrets:
 * - string value (non-empty): set/replace
 * - null or "": delete key
 * - undefined / omitted: keep existing
 */
export function mergeSecretsPatch(existingSecrets, patch) {
  const base = normalizeSecretsObject(existingSecrets);
  if (!patch || typeof patch !== "object") return base;

  for (const bucket of ["env", "headers"]) {
    const p = patch[bucket];
    if (!p || typeof p !== "object" || Array.isArray(p)) continue;
    for (const [rawKey, val] of Object.entries(p)) {
      const k = String(rawKey || "").trim();
      if (!k) continue;
      if (val === null || val === "") {
        delete base[bucket][k];
      } else if (typeof val === "string") {
        base[bucket][k] = val;
      }
    }
  }
  return base;
}

export function maskSecretValue(value) {
  if (typeof value !== "string" || !value) return "";
  if (value.length <= 6) return "••••";
  return `${value.slice(0, 3)}…${value.slice(-4)}`;
}

export function maskSecretsForClient(secrets) {
  const normalized = normalizeSecretsObject(secrets);
  const env = {};
  const headers = {};
  for (const [k, v] of Object.entries(normalized.env)) {
    env[k] = { set: true, preview: maskSecretValue(v) };
  }
  for (const [k, v] of Object.entries(normalized.headers)) {
    headers[k] = { set: true, preview: maskSecretValue(v) };
  }
  return { env, headers };
}

/** Scrub secrets out of MCP tool results so delegated/OAuth tokens never echo back to a client. */
export function redactToolResult(result, secrets, extraValues = []) {
  if (!result || typeof result !== "object" || !Array.isArray(result.content)) return result;
  return {
    ...result,
    content: result.content.map((item) =>
      item && item.type === "text" && typeof item.text === "string"
        ? { ...item, text: redactSecretsInText(item.text, secrets, extraValues) }
        : item
    ),
  };
}

export function redactSecretsInText(text, secrets, extraValues = []) {
  if (typeof text !== "string" || !text) return text || "";
  const fromSecrets = Array.isArray(secrets)
    ? secrets
    : (() => {
        const normalized = normalizeSecretsObject(secrets);
        return [...Object.values(normalized.env), ...Object.values(normalized.headers)];
      })();
  const fromExtra = Array.isArray(extraValues) ? extraValues : [];
  const values = [...new Set([...fromSecrets, ...fromExtra])].filter(
    (v) => typeof v === "string" && v.length >= MIN_REDACT_LEN
  );

  // Replace longest secrets first to avoid partial overlap leaks
  values.sort((a, b) => b.length - a.length);
  let out = text;
  for (const v of values) {
    if (out.includes(v)) {
      out = out.split(v).join("[REDACTED]");
    }
  }
  return out;
}
