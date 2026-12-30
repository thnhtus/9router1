// Ordered JATS XML inline-text and section extraction preserving paragraph
// boundaries and scientific inline markup (MIT License, Companion-Inc/feynman).

import { XMLParser } from "fast-xml-parser";

const parser = new XMLParser({
  preserveOrder: true,
  ignoreAttributes: false,
  removeNSPrefix: true,
  trimValues: false,
  parseTagValue: false,
});

const BLOCK_TAGS = new Set([
  "abstract",
  "sec",
  "title",
  "p",
  "caption",
  "label",
  "list",
  "list-item",
  "def-list",
  "def-item",
  "term",
  "def",
  "disp-quote",
  "verse-line",
  "break",
  "tr",
  "td",
  "th",
]);

function entries(value) {
  return value && typeof value === "object" && !Array.isArray(value)
    ? Object.entries(value).filter(([key]) => key !== ":@" && !key.startsWith("?"))
    : [];
}

export function parseOrderedJats(xml) {
  return parser.parse(xml);
}

export function jatsChildren(value, tag) {
  return (Array.isArray(value) ? value : [value]).flatMap((node) =>
    entries(node)
      .filter(([key]) => key === tag)
      .map(([, children]) => children)
  );
}

export function jatsNodes(value, tag) {
  if (Array.isArray(value)) return value.flatMap((node) => jatsNodes(node, tag));
  return entries(value).flatMap(([key, children]) => [
    ...(key === tag ? [value] : []),
    ...jatsNodes(children, tag),
  ]);
}

export function jatsDescendants(value, tag) {
  return jatsNodes(value, tag).flatMap((node) => jatsChildren(node, tag));
}

export function jatsAttribute(node, name) {
  if (!node || typeof node !== "object") return undefined;
  const attributes = node[":@"];
  if (!attributes || typeof attributes !== "object") return undefined;
  const value = attributes[`@_${name}`];
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

export function jatsText(value, excludedTags = new Set()) {
  function text(node) {
    if (typeof node === "string" || typeof node === "number") return String(node);
    if (Array.isArray(node)) return node.map(text).join("");
    return entries(node)
      .map(([tag, children]) => {
        if (excludedTags.has(tag)) return " ";
        const content = text(children);
        return BLOCK_TAGS.has(tag) ? ` ${content} ` : content;
      })
      .join("");
  }
  return text(value).replace(/\s+/g, " ").trim();
}
