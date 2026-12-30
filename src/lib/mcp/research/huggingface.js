// Hugging Face Hub search, dataset metadata, repo tree, and safe text-file reader.
// Strictly blocks large binary checkpoints/archives. Ported from Companion-Inc/feynman (MIT License).

import {
  cleanQuery,
  getResearchSecret,
  parseRetryAfterMs,
  recordValue,
  REQUEST_TIMEOUT_MS,
  safeLimit,
  sleep,
  withTimeout,
} from "./scienceDatabaseUtils.js";

const HF_API_BASE = "https://huggingface.co/api";
const HF_BASE = "https://huggingface.co";
const DEFAULT_RETRY_WAIT_MS = 1_500;
const MAX_RETRY_WAIT_MS = 5_000;
export const BLOCKED_FILE_EXTENSIONS = new Set([
  ".7z",
  ".bin",
  ".ckpt",
  ".gguf",
  ".h5",
  ".joblib",
  ".onnx",
  ".ot",
  ".parquet",
  ".pt",
  ".pth",
  ".safetensors",
  ".tar",
  ".tgz",
  ".zip",
]);
const API_SEGMENT = { model: "models", dataset: "datasets", space: "spaces" };
const RESOLVE_PREFIX = { model: "", dataset: "datasets/", space: "spaces/" };

let hfRetryDelayOverrideMs;
export function setHuggingFaceRetryDelayForTests(ms) {
  hfRetryDelayOverrideMs = ms !== undefined && ms >= 0 ? ms : undefined;
}

const encodeRepoId = (repo) =>
  repo
    .split("/")
    .map(encodeURIComponent)
    .join("/");

const hfToken = (ctx) =>
  getResearchSecret("HF_TOKEN", ctx) ?? getResearchSecret("HUGGINGFACE_HUB_TOKEN", ctx);

function normalizeRepoType(raw, fallback = "dataset") {
  const v = typeof raw === "string" && raw.trim() ? raw.trim().toLowerCase() : fallback;
  if (!API_SEGMENT[v]) {
    throw new Error(`Invalid Hugging Face repoType "${raw}". Expected model, dataset, or space.`);
  }
  return v;
}

async function fetchWithTimeoutAndRetry(url, errorPrefix, ctx) {
  const token = hfToken(ctx);
  const headers = token ? { Authorization: `Bearer ${token}` } : {};
  for (let attempt = 0; attempt <= 1; attempt += 1) {
    try {
      const response = await withTimeout(REQUEST_TIMEOUT_MS, (signal) =>
        fetch(url, { headers, signal })
      );
      if (response.status === 429 && attempt === 0) {
        const retryAfter = parseRetryAfterMs(response.headers.get("retry-after"));
        const waitMs =
          hfRetryDelayOverrideMs ?? Math.min(retryAfter ?? DEFAULT_RETRY_WAIT_MS, MAX_RETRY_WAIT_MS);
        if (waitMs > 0) await sleep(waitMs);
        continue;
      }
      if (!response.ok) {
        const suffix =
          !token && (response.status === 401 || response.status === 429)
            ? " Set HF_TOKEN (or HUGGINGFACE_HUB_TOKEN) for authenticated access and higher rate limits."
            : "";
        throw new Error(`${errorPrefix}: ${response.status} ${response.statusText}${suffix}`);
      }
      return response;
    } catch (error) {
      if (error instanceof Error && error.name === "AbortError") {
        throw new Error(
          `Hugging Face did not respond within ${REQUEST_TIMEOUT_MS / 1000} s. Retry, or set HF_TOKEN if rate-limited.`
        );
      }
      throw error;
    }
  }
  throw new Error(`${errorPrefix}: retry limit exceeded`);
}

export async function hfSearch(params, ctx = undefined) {
  const query = cleanQuery(params?.query, "hf_search requires a non-empty query.");
  const repoType = normalizeRepoType(params?.repoType, "model");
  const limit = safeLimit(params?.limit, 10, 50);
  const url = new URL(`${HF_API_BASE}/${API_SEGMENT[repoType]}`);
  url.searchParams.set("search", query);
  url.searchParams.set("limit", String(limit));
  if (typeof params?.sort === "string" && ["downloads", "likes", "lastModified"].includes(params.sort)) {
    url.searchParams.set("sort", params.sort);
    url.searchParams.set("direction", "-1");
  }
  const response = await fetchWithTimeoutAndRetry(
    url.toString(),
    "Hugging Face search failed",
    ctx
  );
  const data = await response.json();
  const items = Array.isArray(data) ? data : [];
  return {
    query,
    repoType,
    returned: items.length,
    results: items.slice(0, limit).map((item) => {
      const r = recordValue(item);
      const id = String(r.id || "");
      return {
        id,
        author: r.author,
        downloads: r.downloads,
        likes: r.likes,
        lastModified: r.lastModified,
        private: r.private,
        gated: r.gated,
        tags: Array.isArray(r.tags) ? r.tags.slice(0, 12) : [],
        url: id ? `${HF_BASE}/${RESOLVE_PREFIX[repoType]}${encodeRepoId(id)}` : undefined,
      };
    }),
  };
}

export async function datasetInfo(dataset, ctx = undefined) {
  const clean = cleanQuery(dataset, "hf_dataset_info requires a dataset repo id.");
  const encoded = encodeRepoId(clean);
  const res = await fetchWithTimeoutAndRetry(
    `${HF_API_BASE}/datasets/${encoded}`,
    "Hugging Face request failed",
    ctx
  );
  const record = recordValue(await res.json());
  const card = recordValue(record.cardData);
  return {
    id: record.id,
    author: record.author,
    sha: record.sha,
    lastModified: record.lastModified,
    private: record.private,
    gated: record.gated,
    disabled: record.disabled,
    downloads: record.downloads,
    likes: record.likes,
    tags: record.tags,
    cardData: record.cardData,
    datasetInfo: card.dataset_info ?? card.dataset_infos,
    siblings: record.siblings,
    url: `${HF_BASE}/datasets/${encoded}`,
  };
}

export async function listRepoFiles(params, ctx = undefined) {
  const repo = cleanQuery(params?.repo, "hf_repo_files requires a repo id.");
  const repoType = normalizeRepoType(params?.repoType, "dataset");
  const encoded = encodeRepoId(repo);
  const revision = encodeURIComponent(params?.revision?.trim() || "main");
  const cleanPath = params?.path?.trim().replace(/^\/+/, "");
  const pathSuffix = cleanPath
    ? `/${cleanPath.split("/").map(encodeURIComponent).join("/")}`
    : "";
  const query = new URLSearchParams({ recursive: params?.recursive ? "true" : "false" });
  const res = await fetchWithTimeoutAndRetry(
    `${HF_API_BASE}/${API_SEGMENT[repoType]}/${encoded}/tree/${revision}${pathSuffix}?${query}`,
    "Hugging Face request failed",
    ctx
  );
  const data = await res.json();
  const files = Array.isArray(data) ? data : [];
  const limit = safeLimit(params?.limit, 200, 1000);
  return {
    repo,
    repoType,
    revision: params?.revision || "main",
    path: cleanPath || "",
    count: files.length,
    truncated: files.length > limit,
    files: files.slice(0, limit),
    url: `${HF_BASE}/${RESOLVE_PREFIX[repoType]}${encoded}/tree/${revision}${pathSuffix}`,
  };
}

export async function readRepoFile(params, ctx = undefined) {
  const repo = cleanQuery(params?.repo, "hf_repo_read_file requires a repo id.");
  const rawPath = cleanQuery(params?.path, "hf_repo_read_file requires a file path.");
  const repoType = normalizeRepoType(params?.repoType, "dataset");
  const encoded = encodeRepoId(repo);
  const revision = encodeURIComponent(params?.revision?.trim() || "main");
  const cleanPath = rawPath.replace(/^\/+/, "");
  const fileName = cleanPath.split("/").pop() ?? "";
  const dot = fileName.lastIndexOf(".");
  if (dot >= 0 && BLOCKED_FILE_EXTENSIONS.has(fileName.slice(dot).toLowerCase())) {
    throw new Error(`Refusing to read likely large or binary Hugging Face file: ${cleanPath}`);
  }
  const url = `${HF_BASE}/${RESOLVE_PREFIX[repoType]}${encoded}/resolve/${revision}/${cleanPath
    .split("/")
    .map(encodeURIComponent)
    .join("/")}`;
  const response = await fetchWithTimeoutAndRetry(url, "Hugging Face file read failed", ctx);
  const text = await response.text();
  const maxChars = safeLimit(params?.maxChars, 20_000, 60_000);
  return {
    repo,
    repoType,
    revision: params?.revision || "main",
    path: cleanPath,
    contentType: response.headers.get("content-type") ?? "",
    sizeChars: text.length,
    truncated: text.length > maxChars,
    content:
      text.length <= maxChars
        ? text
        : `${text.slice(0, maxChars)}\n\n[truncated: ${text.length - maxChars} chars omitted]`,
    url,
  };
}
