#!/usr/bin/env node
// Offline evaluation harness for Provider Sniffer billing evidence accuracy (spec 051).
// Usage:
//   node scripts/provider-sniffer-eval.mjs --offline --out specs/051-sniffer-evidence-accuracy/baseline.json [--mode legacy|current]
//   node scripts/provider-sniffer-eval.mjs --report --in <report.json> --out <report.md>

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "..");
const CORPUS_PATH = path.join(REPO_ROOT, "tests", "fixtures", "provider-sniffer", "corpus.json");

function parseArgs(argv) {
  const args = {};
  for (let i = 2; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith("--")) {
      const key = a.slice(2);
      const next = argv[i + 1];
      if (next && !next.startsWith("--")) {
        args[key] = next;
        i++;
      } else {
        args[key] = true;
      }
    }
  }
  return args;
}

function legacyHtmlToText(html) {
  return String(html || "")
    .replace(/<(script|style|noscript)[\s\S]*?<\/\1>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/\s+/g, " ")
    .trim();
}

const LEGACY_NO_BILLING_RE = /(no credit card|without a credit card|no card required|no payment required|free forever)/i;
const LEGACY_BILLING_RE = /(add (a )?(credit card|billing|payment method)|payment method required|billing required|requires? (a )?(credit card|payment method))/i;

function legacyBillingHeuristic(text) {
  if (LEGACY_BILLING_RE.test(text)) return "no";
  if (LEGACY_NO_BILLING_RE.test(text)) return "yes";
  return "unknown";
}

function loadCorpus() {
  const raw = fs.readFileSync(CORPUS_PATH, "utf8");
  const corpus = JSON.parse(raw);
  const casesDir = path.join(path.dirname(CORPUS_PATH), "cases");
  return corpus.cases.map((entry) => {
    const dir = path.join(casesDir, entry.id);
    const expected = JSON.parse(fs.readFileSync(path.join(dir, "expected.json"), "utf8"));
    const htmlPath = path.join(dir, "page.html");
    const mdPath = path.join(dir, "page.md");
    const isHtml = fs.existsSync(htmlPath);
    const content = fs.readFileSync(isHtml ? htmlPath : mdPath, "utf8");
    return { ...entry, expected, isHtml, content };
  });
}

async function loadCurrentExtractor() {
  try {
    const mod = await import(path.join(REPO_ROOT, "src", "lib", "provider-sniffer", "htmlEvidence.js"));
    if (mod?.htmlToStructuredText && mod?.detectBillingSignal && mod?.selectChunks) {
      return mod;
    }
  } catch {
    // Module not implemented yet (baseline run)
  }
  return null;
}

function renderMarkdown(report) {
  const m = report.metrics;
  const lines = [
    `# Provider Sniffer Eval Report (${report.mode})`,
    "",
    `- Generated: ${report.generatedAt}`,
    `- Corpus size: ${m.total}`,
    `- Signal agreement: ${(m.accuracy * 100).toFixed(1)}% (${m.correct}/${m.total})`,
    `- False-free (predicted yes, expected no): ${m.falseFree} (${(m.falseFreeRate * 100).toFixed(1)}%)`,
    `- False-card (predicted no, expected yes): ${m.falseCard} (${(m.falseCardRate * 100).toFixed(1)}%)`,
    `- Unknown on decisive cases: ${m.unknownOnDecisive} (${(m.unknownRate * 100).toFixed(1)}%)`,
    `- Table retention: ${(m.tableRetention * 100).toFixed(1)}%`,
    `- Decisive evidence coverage: ${(m.decisiveCoverage * 100).toFixed(1)}%`,
    "",
    "## Per-case Results",
    "",
    "| Case | Strata | Expected | Predicted | Pass | Table OK | Decisive OK | Notes |",
    "|---|---|---|---|---|---|---|---|",
  ];
  for (const r of report.cases) {
    lines.push(
      `| ${r.id} | ${r.strata.join(", ")} | ${r.expected} | ${r.predicted} | ${r.pass ? "PASS" : "FAIL"} | ${r.tableOk === null ? "-" : r.tableOk ? "YES" : "NO"} | ${r.decisiveOk ? "YES" : "NO"} | ${r.note || ""} |`,
    );
  }
  return lines.join("\n") + "\n";
}

async function main() {
  const args = parseArgs(process.argv);

  if (args.report) {
    const inputPath = path.resolve(REPO_ROOT, String(args.in || ""));
    if (!args.in || !fs.existsSync(inputPath)) {
      console.error("Missing or invalid --in <report.json>");
      process.exit(1);
    }
    const report = JSON.parse(fs.readFileSync(inputPath, "utf8"));
    const md = renderMarkdown(report);
    if (args.out) {
      const outPath = path.resolve(REPO_ROOT, String(args.out));
      fs.mkdirSync(path.dirname(outPath), { recursive: true });
      fs.writeFileSync(outPath, md, "utf8");
    } else {
      process.stdout.write(md);
    }
    return;
  }

  const currentMod = args.mode === "legacy" ? null : await loadCurrentExtractor();
  const mode = currentMod ? "current" : "legacy";
  const cases = loadCorpus();

  const results = [];
  let correct = 0;
  let falseFree = 0;
  let falseCard = 0;
  let unknownOnDecisive = 0;
  let decisiveTotal = 0;
  let decisiveCovered = 0;
  let tableTotal = 0;
  let tableRetained = 0;

  for (const c of cases) {
    const exp = c.expected;
    let extractedText = "";
    let predicted = "unknown";
    let tableOk = null;

    if (currentMod) {
      const structured = c.isHtml
        ? currentMod.htmlToStructuredText(c.content, exp.sourceUrl)
        : { text: c.content, tables: [], jsonLd: [], links: [] };
      const selected = currentMod.selectChunks(
        [{ url: exp.sourceUrl, kind: "pricing", text: structured.text, tables: structured.tables, jsonLd: structured.jsonLd }],
        12000,
      );
      extractedText = selected.combinedText || structured.text;
      const sig = currentMod.detectBillingSignal(extractedText);
      predicted = sig.signal === "affirmative-card" ? "no" : sig.signal === "no-card" ? "yes" : "unknown";
      if (exp.tableRowsExpected) {
        tableTotal++;
        const hasDelimited = structured.tables.some((t) => t.includes(" | ")) || extractedText.includes(" | ");
        tableOk = hasDelimited;
        if (tableOk) tableRetained++;
      }
    } else {
      // Legacy collector: naive htmlToText + 4000-char prefix truncation + regex heuristic.
      extractedText = (c.isHtml ? legacyHtmlToText(c.content) : c.content).slice(0, 4000);
      predicted = legacyBillingHeuristic(extractedText);
      if (exp.tableRowsExpected) {
        tableTotal++;
        tableOk = extractedText.includes(" | ");
        if (tableOk) tableRetained++;
      }
    }

    const expectedSignal = exp.billingSignal || "unknown";
    const isDecisive = expectedSignal === "yes" || expectedSignal === "no";
    const mustContain = Array.isArray(exp.mustContain) ? exp.mustContain : [];
    const lowerText = extractedText.toLowerCase();
    const decisiveOk = mustContain.every((needle) => lowerText.includes(String(needle).toLowerCase()));

    if (isDecisive) {
      decisiveTotal++;
      if (decisiveOk) decisiveCovered++;
      if (predicted === "unknown") unknownOnDecisive++;
    }

    const pass = predicted === expectedSignal;
    if (pass) correct++;
    if (predicted === "yes" && expectedSignal === "no") falseFree++;
    if (predicted === "no" && expectedSignal === "yes") falseCard++;

    results.push({
      id: c.id,
      strata: c.strata,
      expected: expectedSignal,
      predicted,
      pass,
      tableOk,
      decisiveOk,
      note: exp.mustNotForceNo && predicted === "no" ? "forced-no-on-negation" : "",
    });
  }

  const total = cases.length;
  const report = {
    version: 1,
    mode,
    generatedAt: new Date().toISOString(),
    metrics: {
      total,
      correct,
      accuracy: total ? correct / total : 0,
      falseFree,
      falseFreeRate: total ? falseFree / total : 0,
      falseCard,
      falseCardRate: total ? falseCard / total : 0,
      unknownOnDecisive,
      unknownRate: decisiveTotal ? unknownOnDecisive / decisiveTotal : 0,
      tableRetention: tableTotal ? tableRetained / tableTotal : 1,
      decisiveCoverage: decisiveTotal ? decisiveCovered / decisiveTotal : 1,
    },
    cases: results,
  };

  if (args.out) {
    const outPath = path.resolve(REPO_ROOT, String(args.out));
    fs.mkdirSync(path.dirname(outPath), { recursive: true });
    fs.writeFileSync(outPath, JSON.stringify(report, null, 2) + "\n", "utf8");
  } else {
    process.stdout.write(JSON.stringify(report, null, 2) + "\n");
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
