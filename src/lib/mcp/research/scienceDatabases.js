// Unified scholarly database search dispatcher across 8 academic sources:
// arxiv, biorxiv, crossref, europepmc, medrxiv, openalex, pubmed, semanticscholar.
// Ported from Companion-Inc/feynman (MIT License).

import { createRequestPacer } from "./requestPacer.js";
import {
  ArxivTopicQueryError,
  ArxivUnavailableError,
  searchArxiv,
} from "./scienceDatabaseArxiv.js";
import {
  isEuropePmcFullTextQuery,
  searchEuropePmcFullText,
} from "./scienceDatabaseEuropePmcFulltext.js";
import { searchOpenAlex } from "./scienceDatabaseOpenAlex.js";
import { searchPreprints } from "./scienceDatabasePreprints.js";
import { searchPubMed } from "./scienceDatabasePubMed.js";
import {
  arrayValue,
  cleanQuery,
  doiUrl,
  getResearchSecret,
  numberValue,
  parseDoiQuery,
  parseRetryAfterMs,
  recordValue,
  REQUEST_TIMEOUT_MS,
  safeLimit,
  SCIENCE_DB_SCHEMA,
  SCIENCE_DB_USER_AGENT,
  sleep,
  stringValue,
  withTimeout,
} from "./scienceDatabaseUtils.js";

const CROSSREF_BASE = "https://api.crossref.org";
const EUROPE_PMC_SEARCH_URL = "https://www.ebi.ac.uk/europepmc/webservices/rest/search";
const SEMANTIC_SCHOLAR_BASE = "https://api.semanticscholar.org/graph/v1";
const SEMANTIC_SCHOLAR_FIELDS =
  "title,year,authors,venue,citationCount,externalIds,openAccessPdf,abstract";
const SEMANTIC_SCHOLAR_KEY_URL = "https://www.semanticscholar.org/product/api#api-key-form";
export const SCIENCE_DATABASE_SOURCE_IDS = [
  "arxiv",
  "biorxiv",
  "crossref",
  "europepmc",
  "medrxiv",
  "openalex",
  "pubmed",
  "semanticscholar",
];
const OPENALEX_LOOKUP_QUERY =
  /^(?:openalex_\w+|rate-limit|authors?|author-search|sources?|venues?|citations?|references?|work|detail)(?::|\s|$)|^(?:W\d+|doi:\s*10\.|10\.\S+\/)/i;

class ScienceDatabaseRequestError extends Error {
  constructor(message, status, retryAfterMs) {
    super(message);
    this.status = status;
    this.retryAfterMs = retryAfterMs;
  }
}

async function fetchJson(url, headers = {}) {
  return withTimeout(REQUEST_TIMEOUT_MS, async (signal) => {
    const res = await fetch(url, {
      headers: { accept: "application/json", "user-agent": SCIENCE_DB_USER_AGENT, ...headers },
      signal,
    });
    if (!res.ok) {
      throw new ScienceDatabaseRequestError(
        `${url.hostname} request failed: ${res.status} ${res.statusText}`,
        res.status,
        parseRetryAfterMs(res.headers.get("retry-after"))
      );
    }
    return res.json();
  });
}

function firstString(value) {
  if (typeof value === "string") return stringValue(value);
  if (Array.isArray(value)) {
    for (const item of value) {
      const text = firstString(item);
      if (text) return text;
    }
  }
  return undefined;
}

const dateParts = (value) => {
  const parts = arrayValue(recordValue(value)["date-parts"])[0];
  return Array.isArray(parts) ? parts.map((p) => String(p).padStart(2, "0")).join("-") : undefined;
};

const crossrefPacer = createRequestPacer();
export const withCrossrefPacing = (polite, run) => crossrefPacer(polite ? 400 : 1200, run);

let semanticRetryDelayOverrideMs;
export function setSemanticScholarRetryDelayForTests(ms) {
  semanticRetryDelayOverrideMs = ms !== undefined && ms >= 0 ? ms : undefined;
}

function crossrefNotices(value) {
  const notices = new Map();
  for (const item of arrayValue(value)) {
    const entry = recordValue(item);
    const type = stringValue(entry.type);
    if (!type) continue;
    const doi = stringValue(entry.DOI);
    const key = `${type.toLowerCase()}|${doi?.toLowerCase() ?? ""}`;
    const notice = notices.get(key) ?? { type, doi, sources: [] };
    notice.date ??= dateParts(entry.updated);
    const source = stringValue(entry.source);
    if (source && !notice.sources.includes(source)) notice.sources.push(source);
    notices.set(key, notice);
  }
  return [...notices.values()];
}

function crossrefRecord(item) {
  const r = recordValue(item);
  const doi = stringValue(r.DOI);
  const updatedBy = crossrefNotices(r["updated-by"]);
  const updateTo = crossrefNotices(r["update-to"]);
  return {
    doi,
    title: firstString(r.title),
    container: firstString(r["container-title"]),
    type: stringValue(r.type),
    publicationDate:
      dateParts(r["published-print"]) ?? dateParts(r["published-online"]) ?? dateParts(r.issued),
    authors: arrayValue(r.author)
      .map(
        (a) =>
          [stringValue(recordValue(a).given), stringValue(recordValue(a).family)]
            .filter(Boolean)
            .join(" ") || stringValue(recordValue(a).name)
      )
      .filter(Boolean)
      .slice(0, 8),
    citationCount: numberValue(r["is-referenced-by-count"]),
    url: stringValue(r.URL) ?? doiUrl(doi),
    ...(doiUrl(doi) ? { doiUrl: doiUrl(doi) } : {}),
    ...(updatedBy.some((notice) => notice.type.toLowerCase() === "retraction")
      ? { isRetracted: true }
      : {}),
    ...(updatedBy.length ? { updatedBy } : {}),
    ...(updateTo.length ? { updateTo } : {}),
  };
}

async function searchCrossref(params, ctx) {
  const query = cleanQuery(params.query);
  const mailto =
    getResearchSecret("CROSSREF_MAILTO", ctx) || getResearchSecret("NCBI_EMAIL", ctx);
  const lookupDoi = parseDoiQuery(query);
  const url = new URL(`${CROSSREF_BASE}/works${lookupDoi ? `/${encodeURIComponent(lookupDoi)}` : ""}`);
  url.search = new URLSearchParams({
    ...(lookupDoi
      ? {}
      : {
          query,
          rows: String(safeLimit(params.limit)),
          select:
            "DOI,title,published-print,published-online,issued,container-title,author,is-referenced-by-count,URL,type,update-to,updated-by",
        }),
    ...(mailto ? { mailto } : {}),
  }).toString();
  const provenance = {
    docs: "https://www.crossref.org/documentation/retrieve-metadata/rest-api/",
    endpoints: [url.toString()],
  };
  const request = () => withCrossrefPacing(Boolean(mailto), () => fetchJson(url));
  let payload;
  try {
    try {
      payload = recordValue(await request());
    } catch (error) {
      if (!(error instanceof ScienceDatabaseRequestError) || error.status !== 429) throw error;
      await sleep(Math.min(error.retryAfterMs ?? 1500, 5000));
      payload = recordValue(await request());
    }
  } catch (error) {
    if (lookupDoi && error instanceof ScienceDatabaseRequestError && error.status === 404) {
      return {
        schema: SCIENCE_DB_SCHEMA,
        source: "crossref",
        query,
        totalCount: 0,
        returned: 0,
        results: [],
        provenance,
        note: `Crossref has no record for DOI ${lookupDoi}. Some DOIs, including arXiv's, are registered elsewhere; try source arxiv or openalex.`,
      };
    }
    if (!(error instanceof ScienceDatabaseRequestError) || error.status !== 429) throw error;
    throw new Error(
      mailto
        ? "Crossref rate-limited this request (HTTP 429). Wait a few seconds and retry, or look the DOI up with source openalex."
        : "Crossref's public pool rate-limited this request (HTTP 429). Set CROSSREF_MAILTO to your email for Crossref's faster polite pool, wait and retry, or look the DOI up with source openalex."
    );
  }
  const message = recordValue(payload.message);
  const results = (lookupDoi ? [message] : arrayValue(message.items)).map(crossrefRecord);
  return {
    schema: SCIENCE_DB_SCHEMA,
    source: "crossref",
    query,
    totalCount: lookupDoi ? results.length : numberValue(message["total-results"]) ?? results.length,
    returned: results.length,
    results,
    provenance,
  };
}

async function searchEuropePmc(params) {
  const query = cleanQuery(params.query);
  const limit = safeLimit(params.limit);
  if (isEuropePmcFullTextQuery(query)) return searchEuropePmcFullText({ limit, query });
  const url = new URL(EUROPE_PMC_SEARCH_URL);
  url.search = new URLSearchParams({
    query,
    resultType: "lite",
    cursorMark: "*",
    pageSize: String(limit),
    format: "json",
  }).toString();
  const payload = recordValue(await fetchJson(url));
  const results = arrayValue(recordValue(payload.resultList).result).flatMap((item) => {
    const r = recordValue(item);
    const id = stringValue(r.id);
    const source = stringValue(r.source);
    if (!id || !source) return [];
    const doi = stringValue(r.doi);
    return [
      {
        id,
        source,
        pmid: stringValue(r.pmid),
        pmcid: stringValue(r.pmcid),
        doi,
        title: stringValue(r.title),
        authors: stringValue(r.authorString),
        journal: stringValue(r.journalTitle),
        publicationYear: numberValue(r.pubYear),
        publicationType: stringValue(r.pubType),
        citedByCount: numberValue(r.citedByCount),
        isOpenAccess: r.isOpenAccess === "Y",
        inPmc: r.inPMC === "Y",
        hasReferences: r.hasReferences === "Y",
        hasTextMinedTerms: r.hasTextMinedTerms === "Y",
        url: `https://europepmc.org/article/${encodeURIComponent(source)}/${encodeURIComponent(id)}`,
        ...(doiUrl(doi) ? { doiUrl: doiUrl(doi) } : {}),
      },
    ];
  });
  return {
    schema: SCIENCE_DB_SCHEMA,
    source: "europepmc",
    query,
    totalCount: numberValue(payload.hitCount) ?? results.length,
    returned: results.length,
    hasMore: Boolean(stringValue(payload.nextCursorMark)),
    results,
    provenance: {
      docs: "https://europepmc.org/RestfulWebService",
      endpoints: [url.toString()],
    },
  };
}

async function fetchSemanticScholar(url, ctx) {
  const apiKey = getResearchSecret("SEMANTIC_SCHOLAR_API_KEY", ctx);
  const maxAttempts = apiKey ? 6 : 2;
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await fetchJson(url, apiKey ? { "x-api-key": apiKey } : {});
    } catch (error) {
      if (apiKey && error instanceof ScienceDatabaseRequestError && error.status === 403) {
        throw new ScienceDatabaseRequestError(
          "Semantic Scholar rejected SEMANTIC_SCHOLAR_API_KEY (HTTP 403). Check the key, or unset it to use the shared pool; search with source openalex meanwhile.",
          403
        );
      }
      if (!(error instanceof ScienceDatabaseRequestError) || error.status !== 429) throw error;
      if (attempt >= maxAttempts) {
        throw new ScienceDatabaseRequestError(
          apiKey
            ? `Semantic Scholar rate-limited this API key (HTTP 429) after ${maxAttempts} attempts. Wait and retry, or search with source openalex.`
            : `Semantic Scholar's shared anonymous pool is rate-limited (HTTP 429) after one retry. Set SEMANTIC_SCHOLAR_API_KEY (free key: ${SEMANTIC_SCHOLAR_KEY_URL}) or search with source openalex.`,
          429
        );
      }
      const waitMs =
        semanticRetryDelayOverrideMs ??
        Math.min(error.retryAfterMs ?? 1_000 * 2 ** (attempt - 1), 10_000);
      if (waitMs > 0) await sleep(waitMs);
    }
  }
}

export function parseSemanticScholarQuery(raw) {
  let from = "";
  let to = "";
  const query = raw
    .replace(/^\s*semantic:\s*/i, "")
    .replace(/\byear_(from|to)=(\d{4})\b/gi, (_m, kind, year) => {
      if (kind.toLowerCase() === "from") from = year;
      else to = year;
      return " ";
    })
    .replace(/\s+/g, " ")
    .trim();
  return from || to ? { query, year: `${from}-${to}` } : { query };
}

function semanticScholarRecord(item) {
  const r = recordValue(item);
  const paperId = stringValue(r.paperId);
  if (!paperId) return [];
  const ext = recordValue(r.externalIds);
  const doi = stringValue(ext.DOI);
  const rawAbstract = stringValue(r.abstract);
  return [
    {
      paperId,
      title: stringValue(r.title),
      year: numberValue(r.year),
      authors: arrayValue(r.authors)
        .map((a) => stringValue(recordValue(a).name))
        .filter(Boolean)
        .slice(0, 8),
      venue: stringValue(r.venue),
      citationCount: numberValue(r.citationCount),
      doi,
      arxivId: stringValue(ext.ArXiv),
      pmid: stringValue(ext.PubMed),
      openAccessPdf: stringValue(recordValue(r.openAccessPdf).url),
      abstract:
        rawAbstract && rawAbstract.length > 600
          ? `${rawAbstract.slice(0, 600).trimEnd()}…`
          : rawAbstract,
      url: `https://www.semanticscholar.org/paper/${paperId}`,
      ...(doiUrl(doi) ? { doiUrl: doiUrl(doi) } : {}),
    },
  ];
}

async function searchSemanticScholar(params, ctx) {
  const { query, year } = parseSemanticScholarQuery(cleanQuery(params.query));
  const limit = safeLimit(params.limit);
  const makeUrl = (s) => {
    const rel = s === "relevance";
    const url = new URL(`${SEMANTIC_SCHOLAR_BASE}/paper/search${rel ? "" : "/bulk"}`);
    url.search = new URLSearchParams({
      query,
      fields: SEMANTIC_SCHOLAR_FIELDS,
      ...(year ? { year } : {}),
      ...(rel ? { limit: String(limit) } : { sort: s }),
    }).toString();
    return url;
  };
  let sort =
    params.sort === "relevance"
      ? "relevance"
      : params.sort === "pub_date"
        ? "publicationDate:desc"
        : "citationCount:desc";
  const endpoints = [makeUrl(sort)];
  let note;
  let payload;
  try {
    payload = recordValue(await fetchSemanticScholar(endpoints[0], ctx));
  } catch (error) {
    if (
      sort !== "relevance" ||
      getResearchSecret("SEMANTIC_SCHOLAR_API_KEY", ctx) ||
      !(error instanceof ScienceDatabaseRequestError) ||
      error.status !== 429
    ) {
      throw error;
    }
    sort = "citationCount:desc";
    endpoints.push(makeUrl(sort));
    note = `Relevance search was rate-limited (HTTP 429) on Semantic Scholar's shared anonymous pool, so these are citation-sorted bulk results. A free SEMANTIC_SCHOLAR_API_KEY avoids this: ${SEMANTIC_SCHOLAR_KEY_URL}`;
    payload = recordValue(await fetchSemanticScholar(endpoints[1], ctx));
  }
  const results = arrayValue(payload.data).slice(0, limit).flatMap(semanticScholarRecord);
  return {
    schema: SCIENCE_DB_SCHEMA,
    source: "semanticscholar",
    query,
    ...(year ? { year } : {}),
    sort,
    ...(note ? { note } : {}),
    totalCount: numberValue(payload.total) ?? results.length,
    returned: results.length,
    results,
    provenance: {
      docs: "https://api.semanticscholar.org/api-docs/graph",
      license: "https://www.semanticscholar.org/product/api/license",
      endpoints: endpoints.map((e) => e.toString()),
    },
  };
}

const isTimeout = (error) => error instanceof Error && error.name === "AbortError";
const isIndexUnavailable = (error) =>
  isTimeout(error) ||
  (error instanceof ScienceDatabaseRequestError && (error.status === 429 || error.status >= 500)) ||
  (error instanceof Error && /^OpenAlex request failed: (?:429|5\d\d)\b/.test(error.message));

async function withIndexFallback(run, fallback, describe) {
  try {
    return await run();
  } catch (error) {
    if (!fallback || !isIndexUnavailable(error)) throw error;
    try {
      return {
        fallbackNote: describe(error instanceof Error ? error.message : String(error)),
        ...(await fallback()),
      };
    } catch {
      throw error;
    }
  }
}

async function lookupArxivIdsViaFallback(ids, source, ctx) {
  const endpoints = [];
  const results = [];
  const notFound = [];
  for (const id of ids.slice(0, 10)) {
    const bare = id.replace(/v\d+$/, "");
    if (source === "semanticscholar") {
      const url = new URL(`${SEMANTIC_SCHOLAR_BASE}/paper/ARXIV:${bare}`);
      url.searchParams.set("fields", SEMANTIC_SCHOLAR_FIELDS);
      endpoints.push(url.toString());
      try {
        results.push(...semanticScholarRecord(await fetchSemanticScholar(url, ctx)));
      } catch (e) {
        if (!(e instanceof ScienceDatabaseRequestError) || e.status !== 404) throw e;
        notFound.push(id);
      }
    } else {
      try {
        const lookup = await searchOpenAlex(
          { limit: 1, query: `doi:10.48550/arXiv.${bare}`, source: "openalex" },
          ctx
        );
        endpoints.push(
          ...arrayValue(recordValue(lookup.provenance).endpoints).filter(
            (e) => typeof e === "string"
          )
        );
        results.push(...arrayValue(lookup.results).map(recordValue));
      } catch (e) {
        if (e instanceof Error && /^OpenAlex has no work for doi:/i.test(e.message)) {
          notFound.push(id);
        } else {
          throw e;
        }
      }
    }
  }
  return {
    schema: SCIENCE_DB_SCHEMA,
    source,
    query: ids.join(","),
    not_found: notFound,
    results,
    provenance: { endpoints },
  };
}

async function searchArxivWithFallback(params, ctx, allowOpenAlexFallback = true) {
  try {
    return await searchArxiv(params);
  } catch (error) {
    if (error instanceof ArxivTopicQueryError) {
      return {
        fallbackNote:
          "The arxiv source only looks up papers by ID, so this topic was searched with OpenAlex semantic search instead.",
        ...(await searchOpenAlex(
          { limit: params.limit, query: `semantic: ${error.topic}`, source: "openalex" },
          ctx
        )),
      };
    }
    if (error instanceof ArxivUnavailableError) {
      try {
        return {
          fallbackNote: `arXiv was unavailable (${error.message}); these records are from Semantic Scholar.`,
          ...(await lookupArxivIdsViaFallback(error.ids, "semanticscholar", ctx)),
        };
      } catch {
        if (!allowOpenAlexFallback) throw error;
        try {
          return {
            fallbackNote: `arXiv and Semantic Scholar were unavailable (${error.message}); these records are from OpenAlex.`,
            ...(await lookupArxivIdsViaFallback(error.ids, "openalex", ctx)),
          };
        } catch {
          throw error;
        }
      }
    }
    throw error;
  }
}

export async function scienceDatabaseSearch(params, ctx = undefined) {
  if (!params || typeof params !== "object" || Array.isArray(params)) {
    throw new Error("science_database_search requires an object argument.");
  }
  const source = typeof params.source === "string" ? params.source.trim().toLowerCase() : "";
  if (!SCIENCE_DATABASE_SOURCE_IDS.includes(source)) {
    throw new Error(
      `Unsupported source "${params.source}". Expected one of: ${SCIENCE_DATABASE_SOURCE_IDS.join(", ")}.`
    );
  }
  const normalized = { ...params, source };
  if (source === "arxiv") return searchArxivWithFallback(normalized, ctx);
  if (source === "biorxiv" || source === "medrxiv") return searchPreprints(normalized, source);
  if (source === "pubmed") return searchPubMed(normalized, ctx);
  if (source === "crossref") return searchCrossref(normalized, ctx);
  if (source === "europepmc") return searchEuropePmc(normalized);

  const openAlex = () => searchOpenAlex({ limit: normalized.limit, query: normalized.query, source: "openalex" }, ctx);
  const semanticScholar = () => searchSemanticScholar({ ...normalized, source: "semanticscholar" }, ctx);
  if (source === "semanticscholar") {
    return withIndexFallback(
      semanticScholar,
      openAlex,
      (reason) => `Semantic Scholar was unavailable (${reason}); these results are from OpenAlex.`
    );
  }
  try {
    const isLookup =
      OPENALEX_LOOKUP_QUERY.test(String(normalized.query || "").trim()) ||
      Boolean(parseDoiQuery(normalized.query));
    return await withIndexFallback(
      openAlex,
      isLookup ? undefined : semanticScholar,
      (reason) => `OpenAlex was unavailable (${reason}); these results are from Semantic Scholar.`
    );
  } catch (error) {
    const arxivId =
      error instanceof Error
        ? /^OpenAlex has no work for doi:10\.48550\/arxiv\.(.+)$/i.exec(error.message)?.[1]
        : undefined;
    if (!arxivId) throw error;
    return {
      fallbackNote: `OpenAlex has no record of this arXiv DOI yet, so it was looked up on arXiv (${arxivId}).`,
      ...(await searchArxivWithFallback({ ...normalized, source: "arxiv", query: arxivId }, ctx, false)),
    };
  }
}
