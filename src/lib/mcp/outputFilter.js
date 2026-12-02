// Smart output filter for MCP tool results: drops accessibility-tree noise,
// collapses large repeated sibling blocks, and truncates overly long text blocks
// while preserving [ref=eXX] handles and skipping error results.

const COLLAPSE_THRESHOLD = 30;
const COLLAPSE_KEEP_HEAD = 10;
const COLLAPSE_KEEP_TAIL = 5;

function findNthSiblingEnd(lines, start, indent, role, n) {
  let count = 0;
  for (let k = start; k < lines.length; k++) {
    const mm = lines[k].match(/^(\s*)-\s*([a-zA-Z]+)\b/);
    if (mm && mm[1] === indent && mm[2] === role) {
      count++;
      if (count > n) return k;
    }
  }
  return lines.length;
}

function findLastNSiblingStart(lines, end, indent, role, n) {
  const positions = [];
  for (let k = 0; k < end; k++) {
    const mm = lines[k].match(/^(\s*)-\s*([a-zA-Z]+)\b/);
    if (mm && mm[1] === indent && mm[2] === role) positions.push(k);
  }
  return positions.length > n ? positions[positions.length - n] : end;
}

function collapseRepeated(text) {
  const lines = text.split("\n");
  const out = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    const m = line.match(/^(\s*)-\s*([a-zA-Z]+)\b/);
    if (!m) {
      out.push(line);
      i++;
      continue;
    }
    const indent = m[1];
    const role = m[2];
    let j = i;
    while (j < lines.length) {
      const ln = lines[j];
      const mm = ln.match(/^(\s*)-\s*([a-zA-Z]+)\b/);
      if (mm && mm[1] === indent && mm[2] === role) {
        j++;
        continue;
      }
      if (ln.startsWith(`${indent} `) || ln.startsWith(`${indent}\t`)) {
        j++;
        continue;
      }
      break;
    }
    const groupLen = j - i;
    if (groupLen >= COLLAPSE_THRESHOLD) {
      const headEnd = findNthSiblingEnd(lines, i, indent, role, COLLAPSE_KEEP_HEAD);
      const tailStart = findLastNSiblingStart(lines, j, indent, role, COLLAPSE_KEEP_TAIL);
      for (let k = i; k < headEnd; k++) out.push(lines[k]);
      out.push(`${indent}... [${groupLen - COLLAPSE_KEEP_HEAD - COLLAPSE_KEEP_TAIL} similar "${role}" items omitted by 9router MCP Hub]`);
      for (let k = tailStart; k < j; k++) out.push(lines[k]);
    } else {
      for (let k = i; k < j; k++) out.push(lines[k]);
    }
    i = j;
  }
  return out.join("\n");
}

export function smartFilterText(text, maxChars = 50000) {
  if (typeof text !== "string" || text.length < 2000) return text;
  const limit = Math.max(Number(maxChars) || 50000, 2000);
  let out = text;
  out = out.replace(/^\s*-\s*generic:?\s*$/gm, "");
  out = out.replace(/^\s*-\s*text:\s*""\s*$/gm, "");
  out = collapseRepeated(out);
  if (out.length > limit) {
    const head = out.slice(0, Math.max(limit - 260, 500));
    out = `${head}\n\n... [truncated ${text.length - head.length} chars by 9router MCP Hub]`;
  }
  return out;
}

/**
 * Apply smartFilterText to an MCP CallToolResult.
 * Never truncates error results so debugging traces stay intact.
 */
export function filterToolResult(result, { enabled = true, maxOutputChars = 50000 } = {}) {
  if (!enabled || !result || result.isError || !Array.isArray(result.content)) {
    return result;
  }
  let mutated = false;
  const nextContent = result.content.map((item) => {
    if (item?.type === "text" && typeof item.text === "string") {
      const filtered = smartFilterText(item.text, maxOutputChars);
      if (filtered !== item.text) {
        mutated = true;
        return { ...item, text: filtered };
      }
    }
    return item;
  });
  return mutated ? { ...result, content: nextContent } : result;
}
