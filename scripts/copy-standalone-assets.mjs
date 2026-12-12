import { cpSync, existsSync, mkdirSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";

export function copyStandaloneAssets({ projectRoot = process.cwd(), distDir = process.env.NEXT_DIST_DIR || ".next" } = {}) {
  if (process.env.NEXT_TRACING_ROOT_MODE === "workspace") {
    console.log("[standalone-assets] Skipping workspace-traced CLI build; CLI packaging handles assets");
    return;
  }

  const buildDir = resolve(projectRoot, distDir);
  const standaloneDir = resolve(buildDir, "standalone");

  if (!existsSync(standaloneDir)) {
    console.log(`[standalone-assets] No standalone build found at ${standaloneDir}`);
    return;
  }

  const staticSource = resolve(buildDir, "static");
  const staticDestination = resolve(standaloneDir, distDir, "static");
  if (existsSync(staticSource)) {
    cpSync(staticSource, staticDestination, { recursive: true, force: true });
    console.log(`[standalone-assets] Copied static assets to ${staticDestination}`);
  }

  const publicSource = resolve(projectRoot, "public");
  const publicDestination = resolve(standaloneDir, "public");
  if (existsSync(publicSource)) {
    cpSync(publicSource, publicDestination, { recursive: true, force: true });
    console.log(`[standalone-assets] Copied public assets to ${publicDestination}`);
  }

  const skillsSource = resolve(projectRoot, "skills");
  const skillsDestination = resolve(standaloneDir, "skills");
  if (existsSync(skillsSource)) {
    cpSync(skillsSource, skillsDestination, { recursive: true, force: true });
    console.log(`[standalone-assets] Copied built-in skills to ${skillsDestination}`);
  }

  // Changelog markdown served by /api/changelog (English canonical + i18n translations).
  for (const changelog of ["CHANGES.md", "CHANGELOG.md"]) {
    const source = resolve(projectRoot, changelog);
    if (!existsSync(source)) continue;
    cpSync(source, resolve(standaloneDir, changelog), { force: true });
    console.log(`[standalone-assets] Copied ${changelog} to ${standaloneDir}`);
  }

  const i18nSource = resolve(projectRoot, "i18n");
  const i18nDestination = resolve(standaloneDir, "i18n");
  if (existsSync(i18nSource)) {
    mkdirSync(i18nDestination, { recursive: true });
    for (const name of readdirSync(i18nSource)) {
      if (!/^CHANGES\.[A-Za-z0-9_-]+\.md$/.test(name)) continue;
      cpSync(resolve(i18nSource, name), resolve(i18nDestination, name), { force: true });
    }
    console.log(`[standalone-assets] Copied changelog translations to ${i18nDestination}`);
  }

  const serverWrapperSource = resolve(projectRoot, "custom-server.js");
  const serverWrapperDestination = resolve(standaloneDir, "custom-server.js");
  // Without it beside server.js the standalone build serves requests unsanitized.
  if (existsSync(serverWrapperSource)) {
    cpSync(serverWrapperSource, serverWrapperDestination, { force: true });
    console.log(`[standalone-assets] Copied custom-server.js to ${serverWrapperDestination}`);
  }
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(dirname(fileURLToPath(import.meta.url)), "copy-standalone-assets.mjs")) {
  copyStandaloneAssets();
}
