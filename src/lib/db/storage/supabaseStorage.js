// Minimal Supabase Storage REST client for private buckets (`archives`, `backups`).
// Reuses supabaseEnabled(), baseUrl(), headers() from supabaseRest.js.
// Fail-open: callers must catch errors and never delete local data on failure.

import { supabaseEnabled, baseUrl, headers } from "../supabaseRest.js";

const DEFAULT_UPLOAD_TIMEOUT_MS = 120_000;
const DEFAULT_REQUEST_TIMEOUT_MS = 60_000;

function uploadTimeoutMs() {
  const n = Number(process.env.SUPABASE_STORAGE_UPLOAD_TIMEOUT_MS || DEFAULT_UPLOAD_TIMEOUT_MS);
  return Math.max(5_000, Number.isFinite(n) ? n : DEFAULT_UPLOAD_TIMEOUT_MS);
}

function requestTimeoutMs() {
  const n = Number(process.env.SUPABASE_STORAGE_TIMEOUT_MS || DEFAULT_REQUEST_TIMEOUT_MS);
  return Math.max(5_000, Number.isFinite(n) ? n : DEFAULT_REQUEST_TIMEOUT_MS);
}

function encodeObjectPath(objectPath) {
  return String(objectPath || "")
    .replace(/^\/+/, "")
    .split("/")
    .map((seg) => encodeURIComponent(seg))
    .join("/");
}

function encodeBucket(bucket) {
  return encodeURIComponent(String(bucket || "").trim());
}

async function doStorageFetch(path, init = {}, timeoutMs = requestTimeoutMs()) {
  const url = `${baseUrl()}${path}`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const mergedHeaders = { ...headers(), ...(init.headers || {}) };
    return await fetch(url, { ...init, signal: controller.signal, headers: mergedHeaders });
  } finally {
    clearTimeout(timer);
  }
}

export function storageEnabled() {
  return supabaseEnabled();
}

/**
 * Upload binary/Buffer payload to a private Supabase Storage bucket.
 * Throws on HTTP failure or network error.
 */
export async function uploadObject(bucket, objectPath, body, options = {}) {
  if (!storageEnabled()) throw new Error("Supabase Storage is not configured");
  const { contentType = "application/gzip", upsert = false } = options;
  const encBucket = encodeBucket(bucket);
  const encPath = encodeObjectPath(objectPath);
  const payload = Buffer.isBuffer(body) || body instanceof Uint8Array ? body : Buffer.from(body);
  const res = await doStorageFetch(
    `/storage/v1/object/${encBucket}/${encPath}`,
    {
      method: "POST",
      headers: {
        "Content-Type": contentType,
        "x-upsert": upsert ? "true" : "false",
      },
      body: payload,
    },
    uploadTimeoutMs()
  );
  if (!res.ok) {
    const errText = (await res.text().catch(() => "")).slice(0, 300);
    throw new Error(`Supabase Storage UPLOAD ${bucket}/${objectPath}: HTTP ${res.status} ${errText}`);
  }
  let data = null;
  try {
    const text = await res.text();
    data = text ? JSON.parse(text) : null;
  } catch {
    data = null;
  }
  return {
    ok: true,
    bucket,
    path: objectPath,
    bytes: payload.byteLength,
    key: data?.Key || `${bucket}/${objectPath}`,
    id: data?.Id || null,
  };
}

/**
 * Download an object as a Buffer. Returns null if 404.
 */
export async function downloadObject(bucket, objectPath) {
  if (!storageEnabled()) throw new Error("Supabase Storage is not configured");
  const encBucket = encodeBucket(bucket);
  const encPath = encodeObjectPath(objectPath);
  const res = await doStorageFetch(
    `/storage/v1/object/${encBucket}/${encPath}`,
    {
      method: "GET",
      headers: { "Content-Type": "application/octet-stream" },
    },
    uploadTimeoutMs()
  );
  if (res.status === 404) return null;
  if (!res.ok) {
    const errText = (await res.text().catch(() => "")).slice(0, 300);
    throw new Error(`Supabase Storage DOWNLOAD ${bucket}/${objectPath}: HTTP ${res.status} ${errText}`);
  }
  const ab = await res.arrayBuffer();
  return Buffer.from(ab);
}

/**
 * Retrieve object metadata via HEAD request. Returns null if 404.
 */
export async function headObject(bucket, objectPath) {
  if (!storageEnabled()) throw new Error("Supabase Storage is not configured");
  const encBucket = encodeBucket(bucket);
  const encPath = encodeObjectPath(objectPath);
  const res = await doStorageFetch(
    `/storage/v1/object/${encBucket}/${encPath}`,
    {
      method: "HEAD",
      headers: { "Content-Type": "application/octet-stream" },
    },
    requestTimeoutMs()
  );
  if (res.status === 404) return null;
  if (!res.ok) {
    throw new Error(`Supabase Storage HEAD ${bucket}/${objectPath}: HTTP ${res.status}`);
  }
  const contentLength = Number(res.headers.get("content-length") || 0);
  return {
    exists: true,
    size: Number.isFinite(contentLength) ? contentLength : 0,
    contentType: res.headers.get("content-type") || null,
    etag: res.headers.get("etag") || null,
    lastModified: res.headers.get("last-modified") || null,
  };
}

/**
 * List objects inside a bucket prefix using POST /storage/v1/object/list/:bucket.
 */
export async function listObjects(bucket, prefix = "", options = {}) {
  if (!storageEnabled()) throw new Error("Supabase Storage is not configured");
  const { limit = 100, offset = 0, sortBy = { column: "created_at", order: "desc" } } = options;
  const encBucket = encodeBucket(bucket);
  const res = await doStorageFetch(
    `/storage/v1/object/list/${encBucket}`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ prefix, limit, offset, sortBy }),
    },
    requestTimeoutMs()
  );
  if (!res.ok) {
    const errText = (await res.text().catch(() => "")).slice(0, 300);
    throw new Error(`Supabase Storage LIST ${bucket}/${prefix}: HTTP ${res.status} ${errText}`);
  }
  const rows = await res.json();
  return Array.isArray(rows) ? rows : [];
}

/**
 * Delete one or more object paths from a bucket.
 */
export async function deleteObjects(bucket, paths) {
  if (!storageEnabled()) throw new Error("Supabase Storage is not configured");
  const list = (Array.isArray(paths) ? paths : [paths]).map((p) => String(p).replace(/^\/+/, "")).filter(Boolean);
  if (list.length === 0) return { ok: true, deleted: [] };
  const encBucket = encodeBucket(bucket);
  const res = await doStorageFetch(
    `/storage/v1/object/${encBucket}`,
    {
      method: "DELETE",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ prefixes: list }),
    },
    requestTimeoutMs()
  );
  if (!res.ok) {
    const errText = (await res.text().catch(() => "")).slice(0, 300);
    throw new Error(`Supabase Storage DELETE ${bucket}: HTTP ${res.status} ${errText}`);
  }
  let data = null;
  try {
    const text = await res.text();
    data = text ? JSON.parse(text) : null;
  } catch {
    data = null;
  }
  return { ok: true, deleted: Array.isArray(data) ? data : list };
}

const supabaseStorage = {
  storageEnabled,
  uploadObject,
  downloadObject,
  headObject,
  listObjects,
  deleteObjects,
};
export default supabaseStorage;
