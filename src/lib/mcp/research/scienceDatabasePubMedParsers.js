// PubMed & PMC JATS XML parsers preserving ordered inline tags.
// Ported from Companion-Inc/feynman (MIT License).

import { XMLParser } from "fast-xml-parser";
import { jatsChildren, jatsText, parseOrderedJats } from "./jatsText.js";
import {
  listValue,
  numberValue,
  prune,
  recordValue,
  scalarString,
  truncateText,
} from "./scienceDatabaseUtils.js";

const SECTION_TEXT_SNIPPET_CHARS = 1_200;
const MAX_SECTIONS_RETURNED = 10;
const MONTH_MAP = {
  Jan: "01",
  Feb: "02",
  Mar: "03",
  Apr: "04",
  May: "05",
  Jun: "06",
  Jul: "07",
  Aug: "08",
  Sep: "09",
  Oct: "10",
  Nov: "11",
  Dec: "12",
};
const xmlParser = new XMLParser({ ignoreAttributes: false, removeNSPrefix: true });
const orderedTextParser = new XMLParser({
  preserveOrder: true,
  removeNSPrefix: true,
  trimValues: false,
  parseTagValue: false,
});

function textValue(value) {
  if (typeof value === "string" || typeof value === "number") return scalarString(value);
  if (Array.isArray(value)) {
    const parts = value.map(textValue).filter(Boolean);
    return parts.length ? parts.join(" ").replace(/\s+/g, " ").trim() : undefined;
  }
  const record = recordValue(value);
  const direct = scalarString(record["#text"]);
  if (direct) return direct;
  const parts = Object.entries(record)
    .filter(([key]) => !key.startsWith("@_"))
    .map(([, item]) => textValue(item))
    .filter(Boolean);
  return parts.length ? parts.join(" ").replace(/\s+/g, " ").trim() : undefined;
}

const orderedChildren = (value, tag) =>
  listValue(value).flatMap((node) => {
    const children = recordValue(node)[tag];
    return children === undefined ? [] : [children];
  });

function orderedText(value) {
  if (typeof value === "string" || typeof value === "number") return String(value);
  if (Array.isArray(value)) return value.map(orderedText).join("");
  return Object.entries(recordValue(value))
    .filter(([key]) => key !== ":@" && !key.startsWith("?"))
    .map(([, children]) => orderedText(children))
    .join("");
}

const orderedTextValue = (value) =>
  orderedText(value).replace(/\s+/g, " ").trim() || undefined;

const orderedPubmedArticles = (xml) =>
  orderedChildren(
    orderedChildren(orderedTextParser.parse(xml), "PubmedArticleSet")[0],
    "PubmedArticle"
  );

function dateObject(value) {
  const record = recordValue(value);
  const monthRaw = textValue(record.Month);
  const day = textValue(record.Day);
  const output = prune({
    year: textValue(record.Year),
    month: monthRaw
      ? MONTH_MAP[monthRaw] ?? (/^\d+$/.test(monthRaw) ? monthRaw.padStart(2, "0") : monthRaw)
      : undefined,
    day: day && /^\d+$/.test(day) ? day.padStart(2, "0") : day,
  });
  return Object.keys(output).length ? output : undefined;
}

function parseArticleIds(article) {
  const identifiers = {};
  const pmid = textValue(recordValue(article.MedlineCitation).PMID);
  if (pmid) identifiers.pmid = pmid;
  for (const item of listValue(recordValue(recordValue(article.PubmedData).ArticleIdList).ArticleId)) {
    const idType = scalarString(recordValue(item)["@_IdType"])?.toLowerCase();
    const value = textValue(item);
    if (!idType || !value) continue;
    if (idType === "pubmed") identifiers.pmid = value;
    else if (idType === "pmc" || idType === "doi" || idType === "pii") identifiers[idType] = value;
  }
  return identifiers;
}

function parseAuthors(value) {
  return listValue(value).map((item) => {
    const author = recordValue(item);
    const collective = textValue(author.CollectiveName);
    const affiliations = listValue(author.AffiliationInfo)
      .flatMap((info) => listValue(recordValue(info).Affiliation))
      .map(textValue)
      .filter(Boolean);
    return collective
      ? { collectiveName: collective, affiliations }
      : prune({
          lastName: textValue(author.LastName),
          foreName: textValue(author.ForeName),
          initials: textValue(author.Initials),
          affiliations,
        });
  });
}

function parsePubmedArticle(value, orderedArticle) {
  const articleRoot = recordValue(value);
  const citation = recordValue(articleRoot.MedlineCitation);
  const article = recordValue(citation.Article);
  const journal = recordValue(article.Journal);
  const issue = recordValue(journal.JournalIssue);
  const orderedContent = orderedChildren(
    orderedChildren(orderedArticle, "MedlineCitation")[0],
    "Article"
  )[0];
  const abstractParts = orderedChildren(orderedChildren(orderedContent, "Abstract")[0], "AbstractText")
    .map(orderedTextValue)
    .filter(Boolean);
  const identifiers = parseArticleIds(articleRoot);
  return prune({
    identifiers,
    pmid: identifiers.pmid,
    pmcid: identifiers.pmc,
    doi: identifiers.doi,
    title: orderedTextValue(orderedChildren(orderedContent, "ArticleTitle")[0]),
    abstract: abstractParts.length ? abstractParts.join("\n") : undefined,
    journal: prune({
      title: textValue(journal.Title),
      isoAbbreviation: textValue(journal.ISOAbbreviation),
    }),
    authors: parseAuthors(recordValue(article.AuthorList).Author),
    publicationDate: dateObject(issue.PubDate) ?? dateObject(article.ArticleDate),
    meshTerms: listValue(recordValue(citation.MeshHeadingList).MeshHeading)
      .map((h) => textValue(recordValue(h).DescriptorName))
      .filter(Boolean),
    articleTypes: listValue(recordValue(article.PublicationTypeList).PublicationType)
      .map(textValue)
      .filter(Boolean),
    language: textValue(article.Language),
    citation: prune({
      volume: textValue(issue.Volume),
      issue: textValue(issue.Issue),
      pages: textValue(recordValue(article.Pagination).MedlinePgn),
    }),
    url: identifiers.pmid ? `https://pubmed.ncbi.nlm.nih.gov/${identifiers.pmid}/` : undefined,
    doiUrl: identifiers.doi ? `https://doi.org/${identifiers.doi}` : undefined,
  });
}

export function parsePubmedArticles(xml) {
  const set = recordValue(recordValue(xmlParser.parse(xml)).PubmedArticleSet);
  const orderedArticles = orderedPubmedArticles(xml);
  return listValue(set.PubmedArticle).map((article, index) =>
    parsePubmedArticle(article, orderedArticles[index])
  );
}

function jatsArticleId(meta, type) {
  const match = listValue(meta["article-id"]).find(
    (item) => scalarString(recordValue(item)["@_pub-id-type"])?.toLowerCase() === type
  );
  return match ? textValue(match) : undefined;
}

export function parseFullTextXml(xml, pmcid, fallback = {}) {
  const meta = recordValue(
    recordValue(recordValue(recordValue(xmlParser.parse(xml)).article).front)["article-meta"]
  );
  const orderedArticle = jatsChildren(parseOrderedJats(xml), "article")[0];
  const orderedMeta = jatsChildren(jatsChildren(orderedArticle, "front")[0], "article-meta")[0];
  const orderedBody = jatsChildren(orderedArticle, "body")[0];
  const sections = jatsChildren(orderedBody, "sec")
    .map((section, index) => ({
      index: index + 1,
      title: jatsText(jatsChildren(section, "title")[0]) || `Section ${index + 1}`,
      textSnippet: truncateText(
        jatsText(section, new Set(["fig", "table-wrap", "sec"])),
        SECTION_TEXT_SNIPPET_CHARS
      ),
    }))
    .filter((section) => section.textSnippet)
    .slice(0, MAX_SECTIONS_RETURNED);
  const permissions = recordValue(meta.permissions);
  const license = recordValue(permissions.license);
  const licenseType = scalarString(license["@_license-type"]);
  const licenseUrl = scalarString(license["@_href"]);
  return prune({
    inputId: pmcid,
    pmcid,
    pmid: jatsArticleId(meta, "pmid") ?? scalarString(fallback.pmid),
    doi: jatsArticleId(meta, "doi") ?? scalarString(fallback.doi),
    title:
      jatsText(jatsChildren(jatsChildren(orderedMeta, "title-group")[0], "article-title")[0]) ||
      scalarString(fallback.title),
    abstract:
      truncateText(
        jatsChildren(jatsChildren(orderedMeta, "abstract")[0], "p")
          .map((p) => jatsText(p))
          .join(" "),
        2_000
      ) ?? scalarString(fallback.abstractText),
    fullTextStatus: "retrieved",
    fullTextAvailable: true,
    sectionCount: sections.length,
    sections,
    license: prune({
      type: licenseType,
      url: licenseUrl,
      isOpenAccess: Boolean(licenseType || licenseUrl),
    }),
    copyright: prune({
      statement: textValue(permissions["copyright-statement"]),
      year: numberValue(textValue(permissions["copyright-year"])),
    }),
    rawXmlBytes: Buffer.byteLength(xml, "utf8"),
    url: `https://pmc.ncbi.nlm.nih.gov/articles/${pmcid}/`,
    contentPolicy:
      "Returned section snippets are bounded; raw fullTextXML is not included in tool output.",
  });
}

export function copyrightFromPubmedXml(xml) {
  const map = new Map();
  const set = recordValue(recordValue(xmlParser.parse(xml)).PubmedArticleSet);
  const orderedArticles = orderedPubmedArticles(xml);
  for (const [index, rawArticle] of listValue(set.PubmedArticle).entries()) {
    const article = parsePubmedArticle(rawArticle, orderedArticles[index]);
    const pmid = scalarString(article.pmid);
    if (!pmid) continue;
    const copyright = textValue(
      recordValue(recordValue(recordValue(recordValue(rawArticle).MedlineCitation).Article).Abstract)
        .CopyrightInformation
    );
    map.set(pmid, { article, copyright });
  }
  return map;
}
