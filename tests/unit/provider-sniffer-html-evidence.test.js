import { describe, it, expect } from "vitest";
import {
  htmlToStructuredText,
  redactSecrets,
  selectChunks,
} from "../../src/lib/provider-sniffer/htmlEvidence.js";

describe("provider-sniffer htmlEvidence", () => {
  it("preserves table row/column relationships with pipe separators", () => {
    const html = `
      <html><body>
        <h1>Pricing</h1>
        <table>
          <thead><tr><th>Plan</th><th>Price</th><th>Card Required</th></tr></thead>
          <tbody>
            <tr><td>Free</td><td>$0</td><td>No</td></tr>
            <tr><td>Pro</td><td>$20</td><td>Yes</td></tr>
          </tbody>
        </table>
      </body></html>
    `;
    const out = htmlToStructuredText(html, "https://example.com/pricing");
    expect(out.tables).toHaveLength(1);
    expect(out.tables[0]).toContain("Plan | Price | Card Required");
    expect(out.tables[0]).toContain("Free | $0 | No");
    expect(out.tables[0]).toContain("Pro | $20 | Yes");
  });

  it("parses JSON-LD offers and skips malformed JSON-LD blocks", () => {
    const html = `
      <script type="application/ld+json">{ bad json</script>
      <script type="application/ld+json">{"@type":"Offer","name":"Free Tier","price":"0","priceCurrency":"USD"}</script>
      <a href="/billing">Billing</a>
    `;
    const out = htmlToStructuredText(html, "https://example.com/");
    expect(out.jsonLd).toHaveLength(1);
    expect(out.offerSignals[0]).toContain("Free Tier");
    expect(out.links[0]).toEqual({ href: "https://example.com/billing", text: "Billing" });
  });

  it("selects high-scoring billing chunks beyond prefix truncation limit", () => {
    const filler = "Fast global inference SDK streaming endpoint. ".repeat(160);
    const text = `${filler}\n\n## API Billing\nAdd a credit card to enable production API access.`;
    const { combinedText } = selectChunks([{ url: "https://x.dev/pricing", kind: "pricing", text }], 4000);
    expect(combinedText.toLowerCase()).toContain("add a credit card");
  });

  it("redacts API keys, bearer tokens, and long hex credentials", () => {
    const raw = "key=sk-1234567890abcdefghij g=AIzaSyA1234567890abcdefg auth=Bearer eyJhbGciOiJIUzI1NiJ9.payload hex=0123456789abcdef0123456789abcdef";
    const safe = redactSecrets(raw);
    expect(safe).not.toContain("sk-1234567890abcdefghij");
    expect(safe).not.toContain("AIzaSyA1234567890abcdefg");
    expect(safe).not.toContain("eyJhbGciOiJIUzI1NiJ9");
    expect(safe).not.toContain("0123456789abcdef0123456789abcdef");
    expect(safe).toContain("[REDACTED]");
  });
});
