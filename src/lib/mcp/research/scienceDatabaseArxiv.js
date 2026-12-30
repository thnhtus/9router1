// arXiv ID lookup via Atom XML feed with 3s pacing and bounded 429 retry.
// Ported from Companion-Inc/feynman (MIT License).

import { XMLParser } from "fast-xml-parser";
import { createRequestPacer } from "./requestPacer.js";
import {
  cleanQuery,
  doiUrl,
  listValue,
  parseKeyValueQuery,
  parseRetryAfterMs,
  recordValue,
  REQUEST_TIMEOUT_MS,
  SCIENCE_DB_SCHEMA,
  SCIENCE_DB_USER_AGENT,
  sleep,
  stringValue,
  withTimeout,
} from "./scienceDatabaseUtils.js";

const ARXIV_QUERY_URL = "https://export.arxiv.org/api/query";
const MAX_ARXIV_EXACT_RESULTS = 100;
const ARXIV_MAX_429_RETRIES = 2;
const ARXIV_MAX_RETRY_WAIT_MS = 10_000;
const ARXIV_ID_PATTERN = /^(\d{4}\.\d{4,5}|[a-z][a-z-]*(\.[A-Za-z-]+)?\/\d{7})(v\d+)?$/;
const xmlParser = new XMLParser({ ignoreAttributes: false, removeNSPrefix: true });

const arxivPacer = createRequestPacer();
export const ARXIV_MIN_GAP_MS = 3000;
let arxivRetryDelayOverrideMs;

export function setArxivRetryDelayForTests(ms) {
  arxivRetryDelayOverrideMs = ms !== undefined && ms >= 0 ? ms : undefined;
}

export class ArxivTopicQueryError extends Error {
  constructor(message, topic) {
    super(message);
    this.topic = topic;
  }
}

export class ArxivUnavailableError extends Error {
  constructor(message, ids) {
    super(message);
    this.ids = ids;
  }
}

async function fetchText(url, accept) {
  const minGapMs = arxivRetryDelayOverrideMs ?? ARXIV_MIN_GAP_MS;
  for (let attempt = 0; ; attempt += 1) {
    const outcome = await arxivPacer(minGapMs, () =>
      withTimeout(REQUEST_TIMEOUT_MS, async (signal) => {
        const response = await fetch(url, {
          headers: { accept, "user-agent": SCIENCE_DB_USER_AGENT },
          signal,
        });
        if (response.status === 429 && attempt < ARXIV_MAX_429_RETRIES) {
          const retryAfterMs = parseRetryAfterMs(response.headers.get("retry-after"));
          const backoffMs =
            arxivRetryDelayOverrideMs ??
            Math.min(
              ARXIV_MIN_GAP_MS * 2 ** attempt + Math.random() * 750,
              ARXIV_MAX_RETRY_WAIT_MS
            );
          return { retryMs: Math.min(retryAfterMs ?? backoffMs, ARXIV_MAX_RETRY_WAIT_MS) };
        }
        if (!response.ok) {
          throw new Error(`${url.hostname} request failed: ${response.status} ${response.statusText}`);
        }
        return { text: await response.text() };
      })
    );
    if ("text" in outcome) return outcome.text;
    if (outcome.retryMs > 0) await sleep(outcome.retryMs);
  }
}

function normalizeArxivId(raw) {
  return (
    raw
      .trim()
      .replace(/^https?:\/\/(?:export\.)?arxiv\.org\/(?:abs|pdf)\//i, "")
      .replace(/^arxiv:/i, "")
      .replace(/\.pdf$/i, "") || undefined
  );
}

function parseArxivEntry(entry) {
  const idUrl = stringValue(entry.id);
  if (!idUrl) return undefined;
  const idVersioned = idUrl.split("/abs/").pop() ?? idUrl.split("/").pop();
  const match = idVersioned?.match(/^(.*?)(?:v(\d+))?$/);
  const doi = stringValue(entry.doi);
  const pdfLink = listValue(entry.link)
    .map(recordValue)
    .find(
      (l) =>
        stringValue(l["@_title"]) === "pdf" ||
        stringValue(l["@_type"]) === "application/pdf"
    );
  return {
    arxiv_id: match?.[1] || idVersioned,
    version: match?.[2] ? Number(match[2]) : undefined,
    id_versioned: idVersioned,
    title: stringValue(entry.title)?.replace(/\s+/g, " "),
    abstract: stringValue(entry.summary)?.replace(/\s+/g, " "),
    authors: listValue(entry.author)
      .map((a) => stringValue(recordValue(a).name))
      .filter(Boolean)
      .slice(0, 8),
    published: stringValue(entry.published),
    updated: stringValue(entry.updated),
    primary_category: stringValue(recordValue(entry.primary_category)["@_term"]),
    categories: listValue(entry.category)
      .map((c) => stringValue(recordValue(c)["@_term"]))
      .filter(Boolean),
    doi,
    journal_ref: stringValue(entry.journal_ref),
    comment: stringValue(entry.comment),
    abs_url: idUrl,
    pdf_url: stringValue(pdfLink?.["@_href"]),
    ...(doiUrl(doi) ? { doi_url: doiUrl(doi) } : {}),
  };
}

export function arxivTopicText(query) {
  return query
    .replace(/&?\b(?:max_results|start|sortBy|sortOrder)=[^&\s]*/gi, " ")
    .replace(/\b(?:AND|OR|ANDNOT)\s+submittedDate:\[[^\]]*\]/gi, " ")
    .replace(/\bsearch_query[=_:]+/gi, " ")
    .replace(/\b(?:all|ti|abs|au|cat|co|jr):/gi, " ")
    .replace(/[&"()]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export async function searchArxiv(params) {
  const query = cleanQuery(params.query);
  if (/^arxiv_search\b/i.test(query)) {
    throw new Error(
      "arXiv topic search was removed. Search with source semanticscholar or openalex, then look up arXiv IDs here."
    );
  }
  const stripped = query.replace(/^arxiv_get_papers(?::|\s+)?/i, "").trim();
  const parsed = parseKeyValueQuery(stripped);
  const requested = (parsed.flags.ids ?? parsed.text)
    .split(/[,\s]+/)
    .map((id) => id.trim())
    .filter(Boolean)
    .slice(0, MAX_ARXIV_EXACT_RESULTS);
  const ids = [];
  const notFound = [];
  for (const raw of requested) {
    const normalized = normalizeArxivId(raw);
    if (normalized && ARXIV_ID_PATTERN.test(normalized)) ids.push(normalized);
    else notFound.push(raw);
  }
  if (!ids.length) {
    throw new ArxivTopicQueryError(
      `No arXiv IDs found in "${query}". The arxiv source only looks up papers by ID; search topics with source semanticscholar or openalex.`,
      arxivTopicText(parsed.text || stripped)
    );
  }
  const url = new URL(ARXIV_QUERY_URL);
  url.search = new URLSearchParams({
    id_list: ids.join(","),
    max_results: String(ids.length),
  }).toString();
  let xml;
  try {
    xml = await fetchText(url, "application/atom+xml, application/xml;q=0.9, text/xml;q=0.8");
  } catch (error) {
    const reason =
      error instanceof Error && error.name === "AbortError"
        ? `no answer within ${REQUEST_TIMEOUT_MS / 1000} s`
        : error instanceof Error
          ? error.message
          : String(error);
    if (
      error instanceof Error &&
      (error.name === "AbortError" || /request failed: (?:429|5\d\d)\b/.test(error.message))
    ) {
      throw new ArxivUnavailableError(reason, ids);
    }
    throw error;
  }
  const entries = listValue(recordValue(xmlParser.parse(xml).feed).entry).map(recordValue);
  if (entries.length === 1 && stringValue(entries[0]?.id)?.includes("/api/errors")) {
    throw new Error(
      `arXiv API error: ${stringValue(entries[0]?.summary) ?? stringValue(entries[0]?.title) ?? "unknown error"}`
    );
  }
  const byId = new Map();
  for (const row of entries.map(parseArxivEntry).filter(Boolean)) {
    if (row.arxiv_id) {
      const bare = String(row.arxiv_id);
      const latest = byId.get(bare);
      if (!latest || Number(row.version) >= Number(latest.version)) byId.set(bare, row);
    }
    if (row.id_versioned) byId.set(String(row.id_versioned), row);
  }
  const rows = [];
  const duplicates = [];
  const seen = new Map();
  for (const id of ids) {
    const row = byId.get(id);
    if (!row) notFound.push(id);
    else if (seen.has(row)) duplicates.push({ requested: id, resolved_as: seen.get(row) });
    else {
      seen.set(row, id);
      rows.push(row);
    }
  }
  return {
    schema: SCIENCE_DB_SCHEMA,
    source: "arxiv",
    query,
    mode: "arxiv_get_papers",
    n_requested: requested.length,
    n_found: rows.length,
    duplicates,
    not_found: notFound,
    records: rows,
    results: rows,
    provenance: {
      docs: "https://info.arxiv.org/help/api/user-manual.html",
      endpoints: [url.toString()],
    },
  };
}
