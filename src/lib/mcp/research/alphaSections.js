// Extracts named paper sections from structured or Markdown/text paper reports.
// Ported from Companion-Inc/feynman (MIT License).

const SECTION_ALIASES = {
  abstract: ["abstract", "summary", "overview"],
  introduction: ["introduction", "background", "motivation"],
  methodology: ["methodology", "methods", "approach", "method"],
  experiments: ["experiments", "experimental setup", "evaluation setup", "setup"],
  results: ["results", "findings", "performance"],
  discussion: ["discussion", "analysis", "interpretation"],
  limitations: ["limitations", "limit", "weaknesses"],
  conclusion: ["conclusion", "conclusions", "closing"],
};

const HEADING_LINE = /^\s*(?:#{1,6}\s*)?(?:[0-9]+(?:\.[0-9]+)*\s+)?[A-Za-z][A-Za-z\s\-/]{2,80}:?\s*$/;
const END_MATTER =
  /^(?:references|bibliography|acknowledg(?:e)?ments|appendi(?:ces|x)(?: [a-z])?):?$/i;

const normalizeToken = (value) =>
  value
    .trim()
    .toLowerCase()
    .replace(/^[#\s]+/, "")
    .replace(/^[0-9]+(?:\.[0-9]+)*\s+/, "")
    .replace(/[^a-z\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();

const toRecord = (value) =>
  value && typeof value === "object" && !Array.isArray(value) ? value : undefined;

function canonicalizeSection(value) {
  const token = normalizeToken(value);
  return token
    ? Object.entries(SECTION_ALIASES).find(([, aliases]) => aliases.includes(token))?.[0]
    : undefined;
}

function pickObjectSections(content, requested) {
  const selected = {};
  const record = toRecord(content);
  if (!record) return selected;
  for (const source of [record, toRecord(record.sections)].filter(Boolean)) {
    const entries = Object.entries(source);
    for (const section of requested) {
      if (section in selected) continue;
      const aliases = SECTION_ALIASES[section] ?? [section];
      const match = entries.find(([key]) => aliases.includes(normalizeToken(key)));
      if (match) selected[section] = match[1];
    }
  }
  return selected;
}

function pickTextSections(content, requested) {
  const selected = {};
  const buffers = new Map();
  let active;
  let fence;
  for (const line of content.split(/\r?\n/)) {
    const marker = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
    if (fence || marker) {
      active?.lines.push(line);
      if (fence) {
        if (marker?.[1].startsWith(fence) && !marker[2].trim()) fence = undefined;
      } else if (marker && (marker[1].startsWith("~") || !marker[2].includes("`"))) {
        fence = marker[1];
      }
      continue;
    }

    const depth = /^ {0,3}(#{1,6})(?:[ \t]+|$)/.exec(line)?.[1].length;
    const section = canonicalizeSection(line);
    if (active?.depth !== undefined) {
      const otherSection = section !== undefined && section !== active.section;
      const isBody =
        depth === undefined
          ? !(
              HEADING_LINE.test(line) &&
              (otherSection || /^\s*\d+\s+[A-Z]/.test(line) || END_MATTER.test(line.trim()))
            )
          : depth > active.depth && !otherSection;
      if (isBody) {
        active.lines.push(line);
        continue;
      }
      active = undefined;
    }
    if (section && requested.includes(section)) {
      const lines = buffers.get(section) ?? [];
      buffers.set(section, lines);
      active = { section, depth, lines };
    } else if (active && HEADING_LINE.test(line)) {
      active = undefined;
    } else {
      active?.lines.push(line);
    }
  }
  for (const section of requested) {
    const body = (buffers.get(section) ?? []).join("\n").trim();
    if (body) selected[section] = body;
  }
  return selected;
}

export function extractPaperSections(content, section, sections) {
  const requested = [
    ...new Set(
      [section, ...(sections ?? [])]
        .filter((v) => typeof v === "string")
        .map(canonicalizeSection)
        .filter(Boolean)
    ),
  ];
  if (!requested.length) return { requested: [], selected: {}, missing: [] };
  const selected =
    typeof content === "string"
      ? pickTextSections(content, requested)
      : pickObjectSections(content, requested);
  return {
    requested,
    selected,
    missing: requested.filter((name) => !(name in selected)),
  };
}
