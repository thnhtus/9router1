import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// The route resolves files from process.cwd(), so point it at a fixture root.
let GET;
let root;

beforeAll(async () => {
  root = mkdtempSync(join(tmpdir(), "changelog-route-"));
  mkdirSync(join(root, "i18n"));
  writeFileSync(join(root, "CHANGES.md"), "# Local changes\n\n- one\n");
  writeFileSync(join(root, "CHANGELOG.md"), "# Upstream\n");
  writeFileSync(join(root, "i18n", "CHANGES.vi.md"), "# Thay đổi\n");
  writeFileSync(join(root, "i18n", "CHANGES.zh-CN.md"), "# 变更\n");
  writeFileSync(join(root, "i18n", "README.vi.md"), "not a changelog\n");
  process.chdir(root);
  ({ GET } = await import("@/app/api/changelog/route.js"));
});

afterAll(() => {
  rmSync(root, { recursive: true, force: true });
});

const call = (url = "http://local/api/changelog") => GET(new Request(url));

describe("/api/changelog", () => {
  it("lists the English entry, available translations and upstream file", async () => {
    const res = await call();
    const json = await res.json();
    expect(json.default).toBe("CHANGES.md");
    expect(json.upstream).toBe("CHANGELOG.md");
    expect(json.translations.map((t) => t.locale)).toEqual(["vi", "zh-CN"]);
    expect(json.translations[0].name).toBe("Tiếng Việt");
  });

  it("returns the English entry by default file name", async () => {
    const json = await (await call("http://local/api/changelog?file=CHANGES.md")).json();
    expect(json.file).toBe("CHANGES.md");
    expect(json.content).toContain("# Local changes");
  });

  it("returns a translation when it exists", async () => {
    const json = await (await call("http://local/api/changelog?file=i18n%2FCHANGES.vi.md")).json();
    expect(json.content).toContain("# Thay đổi");
  });

  it("rejects unknown files and path traversal", async () => {
    for (const file of ["i18n/CHANGES.xx.md", "../README.md", "i18n/../CHANGELOG.md", "package.json"]) {
      const res = await call(`http://local/api/changelog?file=${encodeURIComponent(file)}`);
      expect(res.status).toBe(400);
    }
  });

  it("404s a whitelisted but missing file", async () => {
    rmSync(join(root, "CHANGELOG.md"));
    const res = await call("http://local/api/changelog?file=CHANGELOG.md");
    expect(res.status).toBe(404);
    writeFileSync(join(root, "CHANGELOG.md"), "# Upstream\n");
  });
});
