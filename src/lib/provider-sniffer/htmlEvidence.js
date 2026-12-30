// Table-aware HTML evidence extraction, secret redaction, negation-aware
// billing signal detection, chunk selection, quote/fact extraction, and
// conflict detection for Provider Sniffer (spec 051).

/** Decode common HTML entities without external deps. */
function decodeEntities(str) {
  return String(str || "")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, "\"")
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&#(\d+);/g, (_m, n) => String.fromCharCode(Number(n)));
}

/** Mask obvious secret/key-like material before persistence or third-party transmission. */
export function redactSecrets(text) {
  return String(text || "")
    .replace(/\bsk-[A-Za-z0-9_-]{12,}\b/g, "sk-[REDACTED]")
    .replace(/\bAIza[0-9A-Za-z_-]{16,}\b/g, "AIza[REDACTED]")
    .replace(/\b(Bearer\s+)[A-Za-z0-9._~+/-]{12,}\b/gi, "$1[REDACTED]")
    .replace(/\b[0-9a-f]{32,}\b/gi, "[REDACTED_HEX]")
    .replace(/\b[A-Za-z0-9+/]{40,}={0,2}\b/g, "[REDACTED_TOKEN]");
}

/** Strip an HTML fragment to flat text (mirrors legacy htmlToText). */
export function htmlToText(html) {
  return decodeEntities(
    String(html || "")
      .replace(/<(script|style|noscript)[\s\S]*?<\/\1>/gi, " ")
      .replace(/<[^>]+>/g, " "),
  )
    .replace(/\s+/g, " ")
    .trim();
}

/** Serialize an HTML <table> inner markup into row lines with " | " separators. */
function serializeTable(tableInner) {
  // Flatten nested tables depth-first without dropping cells.
  const withoutNested = tableInner.replace(/<table\b[^>]*>([\s\S]*?)<\/table>/gi, (_m, inner) => {
    return ` ${serializeTable(inner).replace(/\n/g, " ; ")} `;
  });

  const rows = [...withoutNested.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi)];
  const lines = [];
  for (const row of rows) {
    const rowHtml = row[1];
    const hasTh = /<th\b/i.test(rowHtml);
    const cells = [...rowHtml.matchAll(/<(th|td)\b[^>]*>([\s\S]*?)<\/\1>/gi)]
      .map((c) => htmlToText(c[2]).replace(/\|/g, "/").trim())
      .filter((c) => c.length > 0);
    if (!cells.length) continue;
    lines.push(cells.join(" | "));
    if (hasTh && lines.length === 1) {
      lines.push(cells.map(() => "---").join(" | "));
    }
  }
  return lines.join("\n");
}

function parseJsonLdBlocks(html) {
  const blocks = [];
  const matches = String(html || "").matchAll(
    /<script\b[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi,
  );
  for (const m of matches) {
    try {
      const parsed = JSON.parse(m[1].trim());
      if (parsed && typeof parsed === "object") blocks.push(parsed);
    } catch {
      // skip invalid JSON-LD block
    }
  }
  return blocks;
}

function extractOfferSignalsFromJsonLd(jsonLdBlocks) {
  const signals = [];
  const visit = (node) => {
    if (!node || typeof node !== "object") return;
    if (Array.isArray(node)) {
      for (const item of node) visit(item);
      return;
    }
    const type = String(node["@type"] || "").toLowerCase();
    if (type.includes("offer") && (node.price !== undefined || node.description)) {
      const price = node.price !== undefined ? `${node.priceCurrency || ""} ${node.price}`.trim() : "";
      const name = node.name || node.description || "";
      const line = [name, price].filter(Boolean).join(": ").trim();
      if (line) signals.push(redactSecrets(line).slice(0, 160));
    }
    if (node.offers) visit(node.offers);
    if (node["@graph"]) visit(node["@graph"]);
  };
  visit(jsonLdBlocks);
  return signals.slice(0, 5);
}

function extractLinks(html, baseUrl) {
  const links = [];
  const matches = String(html || "").matchAll(/<a\b[^>]*href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi);
  for (const m of matches) {
    const rawHref = decodeEntities(m[1]).trim();
    const label = htmlToText(m[2]).slice(0, 120);
    if (!rawHref) continue;
    let href = rawHref;
    if (baseUrl && !/^(mailto|tel|javascript|data|#):?/i.test(rawHref)) {
      try {
        href = new URL(rawHref, baseUrl).toString();
      } catch {
        href = rawHref;
      }
    }
    links.push({ href, text: label });
  }
  return links;
}

/**
 * Structured HTML extraction: preserves pricing tables as pipe-delimited rows,
 * parses JSON-LD blocks, extracts links, and keeps readable block text.
 */
export function htmlToStructuredText(html, baseUrl = null) {
  const raw = String(html || "");
  const jsonLd = parseJsonLdBlocks(raw);
  const links = extractLinks(raw, baseUrl);
  const tables = [];

  // Replace tables with serialized placeholders so rows stay intact in text.
  const withoutNoise = raw
    .replace(/<(script|style|noscript)[\s\S]*?<\/\1>/gi, " ")
    .replace(/<table\b[^>]*>([\s\S]*?)<\/table>/gi, (_m, inner) => {
      const serialized = serializeTable(inner);
      if (serialized) {
        tables.push(serialized);
        return `\n\n[TABLE]\n${serialized}\n[/TABLE]\n\n`;
      }
      return "\n";
    })
    .replace(/<\/(p|div|section|article|h[1-6]|li|tr|br)\s*>/gi, "\n")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<[^>]+>/g, " ");

  const text = decodeEntities(withoutNoise)
    .split(/\n+/)
    .map((line) => line.replace(/[ \t]+/g, " ").trim())
    .filter(Boolean)
    .join("\n");

  const offerSignals = extractOfferSignalsFromJsonLd(jsonLd);
  return {
    text,
    tables,
    jsonLd,
    offerSignals,
    links,
  };
}

const CARD_PHRASE_RE = /(?:add (?:a )?(?:credit card|debit card|billing(?: method)?|payment method)|(?:credit card|debit card|payment method|billing(?: method)?)(?: is)? required|requires? (?:a )?(?:credit card|debit card|payment method|billing(?: method)?)|credit card on file)/gi;
const NO_CARD_PHRASE_RE = /(?:no credit card(?: required)?|without (?:a )?(?:credit card|payment method)|no card required|no payment(?: method)? required|does not require (?:a )?(?:credit card|payment method)|don'?t need (?:to add )?(?:a )?(?:credit card|payment method)|do not need (?:to add )?(?:a )?(?:credit card|payment method)|free forever)/i;
const NEGATION_BEFORE_RE = /\b(?:no|not|never|without|don'?t|doesn'?t|isn'?t|aren'?t|won'?t|unlikely|zero|none|free from)\b/i;
const QUESTION_CONTEXT_RE = /\?\s*$|^(?:do i|does it|is a|will i|can i|faq\b)/i;
const PLAYGROUND_TERM_RE = /\b(?:playground|demo|sandbox|web ui|chat ui)\b/i;
const API_TERM_RE = /\b(?:api|api keys?|endpoint|programmatic|production)\b/i;
const TRIAL_TERM_RE = /\b(?:trial|starter credit|free credit|\$\d+\s*(?:in\s*)?(?:free\s*)?credit)\b/i;

function splitClauses(text) {
  return String(text || "")
    .split(/(?<=[.!?])\s+|\n+|;\s+|\s+-\s+|\b(?:but|however|although|whereas|while)\b/i)
    .map((s) => s.trim())
    .filter(Boolean);
}

/**
 * Negation-aware deterministic billing signal detector.
 * Returns { signal: "affirmative-card" | "no-card" | "unknown", matches: [], billingStatement, noCardStatement, cardRequiredForPlayground, trialRequiresCard }.
 */
export function detectBillingSignal(text) {
  const src = String(text || "");
  if (!src.trim()) {
    return {
      signal: "unknown",
      matches: [],
      billingStatement: null,
      noCardStatement: null,
      cardRequiredForPlayground: null,
      trialRequiresCard: null,
    };
  }

  const clauses = splitClauses(src);
  const matches = [];
  let affirmativeCard = null;
  let noCardStatement = null;
  let playgroundOnlyCard = null;
  let trialRequiresCard = null;

  for (const clause of clauses) {
    if (NO_CARD_PHRASE_RE.test(clause) && !noCardStatement) {
      noCardStatement = redactSecrets(clause).slice(0, 240);
    }

    CARD_PHRASE_RE.lastIndex = 0;
    let m;
    while ((m = CARD_PHRASE_RE.exec(clause)) !== null) {
      const idx = m.index;
      const before = clause.slice(Math.max(0, idx - 60), idx);
      const isNegated = NEGATION_BEFORE_RE.test(before);
      const isQuestion = QUESTION_CONTEXT_RE.test(clause) || clause.includes("?");
      const isNav = clause.length < 28 && !/\b(api|required|start|use|access)\b/i.test(clause);
      matches.push({
        phrase: m[0],
        clause: redactSecrets(clause).slice(0, 240),
        negated: isNegated || isQuestion || isNav,
        isQuestion,
      });

      if (!isNegated && !isQuestion && !isNav) {
        if (PLAYGROUND_TERM_RE.test(clause) && !API_TERM_RE.test(clause)) {
          playgroundOnlyCard = true;
        } else {
          if (!affirmativeCard) affirmativeCard = redactSecrets(clause).slice(0, 240);
          if (TRIAL_TERM_RE.test(clause) || TRIAL_TERM_RE.test(src)) {
            trialRequiresCard = true;
          }
        }
      }
    }
  }

  // Fallback check: full-text negation phrase when clause split missed it.
  if (!noCardStatement && NO_CARD_PHRASE_RE.test(src)) {
    const m = src.match(NO_CARD_PHRASE_RE);
    if (m) noCardStatement = redactSecrets(m[0]).slice(0, 240);
  }

  let signal = "unknown";
  if (affirmativeCard) signal = "affirmative-card";
  else if (noCardStatement) signal = "no-card";

  return {
    signal,
    matches,
    billingStatement: affirmativeCard,
    noCardStatement,
    cardRequiredForPlayground: playgroundOnlyCard,
    trialRequiresCard,
  };
}

/** Keep legacy billingHeuristic export signature & behavior intact. */
const LEGACY_NO_BILLING_RE = /(no credit card|without a credit card|no card required|no payment required|free forever)/i;
const LEGACY_BILLING_RE = /(add (a )?(credit card|billing|payment method)|payment method required|billing required|requires? (a )?(credit card|payment method))/i;
export function billingHeuristic(text) {
  if (LEGACY_BILLING_RE.test(text)) return "no";
  if (LEGACY_NO_BILLING_RE.test(text)) return "yes";
  return "unknown";
}

const CHUNK_SCORE_TERMS = [
  { re: /credit card|debit card|payment method|billing/gi, weight: 8 },
  { re: /pricing|price|plan|tier/gi, weight: 5 },
  { re: /free(?:\s+tier|\s+trial|\s+forever)?|trial\s+credit|starter\s+credit/gi, weight: 5 },
  { re: /rate\s*limit|req\/(?:min|day|s)|tokens?\/(?:min|day)/gi, weight: 3 },
  { re: /\|/g, weight: 2 },
];

function scoreChunk(text, containsTable) {
  let score = containsTable ? 10 : 0;
  for (const { re, weight } of CHUNK_SCORE_TERMS) {
    re.lastIndex = 0;
    const hits = text.match(re);
    if (hits) score += Math.min(hits.length, 4) * weight;
  }
  const sig = detectBillingSignal(text);
  if (sig.signal === "affirmative-card") score += 30;
  if (sig.signal === "no-card") score += 20;
  return score;
}

/**
 * Select the most billing-relevant chunks across collected sources within maxChars.
 * Always keeps chunks with affirmative/negated card statements or pricing tables.
 */
export function selectChunks(sources = [], maxChars = 12000) {
  const budget = Math.max(1000, Number(maxChars) || 12000);
  const candidates = [];

  for (const src of sources) {
    const raw = String(src?.text || "").trim();
    if (!raw) continue;
    const sourceUrl = src.url || src.sourceUrl || "";
    const sourceKind = src.kind || src.sourceKind || "provider-page";
    const via = src.via || "unknown";

    // Split by paragraph/section/line blocks up to ~1800 chars each.
    const paragraphs = raw.split(/\n+|(?=\[TABLE\])|(?<=\[\/TABLE\])/);
    let buffer = "";
    let heading = null;

    const flush = () => {
      const text = redactSecrets(buffer.trim()).slice(0, 2000);
      if (!text) return;
      const containsTable = text.includes("[TABLE]") || text.includes(" | ");
      candidates.push({
        sourceUrl,
        sourceKind,
        via,
        heading,
        text,
        containsTable,
        score: scoreChunk(text, containsTable),
      });
      buffer = "";
    };

    for (const p of paragraphs) {
      const trimmed = p.trim();
      if (!trimmed) continue;
      if (/^#{1,3}\s+/.test(trimmed) || (trimmed.length < 60 && !trimmed.includes(".") && /^[A-Z]/.test(trimmed))) {
        if (buffer) flush();
        heading = trimmed.replace(/^#+\s+/, "").slice(0, 80);
      }
      if (buffer && buffer.length + trimmed.length + 1 > 1600) {
        flush();
      }
      buffer = buffer ? `${buffer}\n${trimmed}` : trimmed;
    }
    flush();
  }

  candidates.sort((a, b) => b.score - a.score || (b.containsTable ? 1 : 0) - (a.containsTable ? 1 : 0));

  const selected = [];
  let used = 0;
  for (const chunk of candidates) {
    const label = `[${chunk.sourceUrl || chunk.sourceKind} via:${chunk.via}] `;
    const needed = label.length + chunk.text.length + 1;
    if (selected.length > 0 && used + needed > budget) {
      // Keep scanning in case a smaller high-priority chunk still fits.
      if (chunk.score < 20) break;
      continue;
    }
    selected.push(chunk);
    used += needed;
    if (used >= budget) break;
  }

  const combinedText = selected
    .map((c) => `[${c.sourceUrl || c.sourceKind}] ${c.text}`)
    .join("\n")
    .slice(0, budget);

  return { selectedChunks: selected, combinedText };
}

/** Extract up to 3 secret-redacted provenance quotes (40–280 chars). */
export function extractQuotes(chunks = []) {
  const quotes = [];
  const seen = new Set();

  for (const chunk of chunks) {
    if (quotes.length >= 3) break;
    const sentences = splitClauses(chunk.text);
    for (const s of sentences) {
      if (quotes.length >= 3) break;
      const cleaned = redactSecrets(s).replace(/\s+/g, " ").trim();
      if (cleaned.length < 40) continue;
      const clipped = cleaned.slice(0, 280);
      if (seen.has(clipped)) continue;

      const sig = detectBillingSignal(cleaned);
      let signal = "other";
      if (sig.signal === "affirmative-card") {
        signal = sig.trialRequiresCard ? "trial-card" : "card-required";
      } else if (sig.signal === "no-card") {
        signal = "no-card";
      } else if (/price|pricing|\$\d+|req\/|free tier|plan/i.test(cleaned)) {
        signal = "pricing";
      } else {
        continue;
      }

      seen.add(clipped);
      quotes.push({
        text: clipped,
        sourceUrl: chunk.sourceUrl || "",
        sourceKind: chunk.sourceKind || "provider-page",
        signal,
      });
    }
  }

  return quotes;
}

/** Extract structured BillingFacts from selected chunks and optional catalog profile. */
export function extractFacts(chunks = [], catalogProfile = null, offerSignals = []) {
  const combined = chunks.map((c) => c.text).join("\n");
  const sig = detectBillingSignal(combined);
  const pricingSignals = [...(offerSignals || [])];

  for (const chunk of chunks) {
    if (pricingSignals.length >= 5) break;
    const lines = chunk.text.split("\n");
    for (const line of lines) {
      if (pricingSignals.length >= 5) break;
      const clean = redactSecrets(line).trim();
      if (!clean || clean.startsWith("[TABLE]") || clean.startsWith("[/TABLE]")) continue;
      if (clean.includes(" | ") || /\$\d+|req\/(?:min|day|s)|tokens?\/(?:min|day)|free tier/i.test(clean)) {
        const snippet = clean.slice(0, 160);
        if (!pricingSignals.includes(snippet)) pricingSignals.push(snippet);
      }
    }
  }

  const facts = {
    cardRequiredForApi: sig.signal === "affirmative-card" ? true : sig.signal === "no-card" ? false : null,
    cardRequiredForPlayground: sig.cardRequiredForPlayground,
    trialRequiresCard: sig.trialRequiresCard,
    noCardStatement: sig.noCardStatement,
    billingStatement: sig.billingStatement,
    pricingSignals: pricingSignals.slice(0, 5),
  };

  if (catalogProfile && typeof catalogProfile === "object") {
    facts.catalogSignals = {
      freeTier: catalogProfile.freeTier ?? null,
      signupRequirement: catalogProfile.signupRequirement ?? null,
      verified: Boolean(catalogProfile.verified),
    };
  }

  return facts;
}

/** Detect conflicts between curated directory claims, playground wording, and site evidence. */
export function detectConflicts(facts, catalogProfile = null, sourceSignals = []) {
  const conflicts = [];
  const add = (code) => {
    if (conflicts.length < 5 && !conflicts.includes(code)) conflicts.push(code);
  };

  const catalogSaysFree = catalogProfile?.freeTier === "truly_free" || catalogProfile?.signupRequirement === "no";
  if (catalogSaysFree && facts?.cardRequiredForApi === true) {
    add("catalog-free-vs-site-card");
  }
  if (facts?.noCardStatement && facts?.billingStatement && /playground|demo/i.test(facts.noCardStatement)) {
    add("playground-free-vs-api-card");
  }
  if (facts?.trialRequiresCard && facts?.noCardStatement) {
    add("trial-credits-vs-no-card");
  }

  const uniqueSignals = new Set(sourceSignals.filter((s) => s === "affirmative-card" || s === "no-card"));
  if (uniqueSignals.size > 1) {
    add("sources-disagree");
  }

  return conflicts;
}
