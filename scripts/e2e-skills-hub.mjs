#!/usr/bin/env node
/**
 * Browser E2E verification for Skills Hub (specs/029-skills-hub-upgrades T026-T027).
 * Runs against the already-running instance at BASE_URL (default http://127.0.0.1:20128).
 * Does NOT mutate local harness symlinks (inspects Connect & Sync dry-run state).
 * Always cleans up any `e2e-` prefixed skills and profiles in finally.
 */
import { chromium } from "playwright-core";
import { existsSync } from "node:fs";

const BASE_URL = process.env.E2E_BASE_URL || "http://127.0.0.1:20128";
const PASSWORD = process.env.E2E_DASHBOARD_PASSWORD || "123456";
const RUN_ID = Date.now().toString(36);
const SKILL_SLUGS = [`e2e-skill-a-${RUN_ID}`, `e2e-skill-b-${RUN_ID}`];
const PROFILE_NAME = `E2E Profile ${RUN_ID}`;
const PROFILE_SLUG = `e2e-profile-${RUN_ID}`;

function resolveExecutablePath() {
  const chromeApp = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
  if (existsSync(chromeApp)) return chromeApp;
  return undefined;
}

async function runStep(name, selectorHint, fn) {
  try {
    const detail = await fn();
    console.log(`PASS | ${name}${detail ? ` (${detail})` : ""}`);
  } catch (err) {
    const wrapped = new Error(`FAIL at step "${name}" [selector: ${selectorHint}]: ${err.message}`);
    wrapped.cause = err;
    throw wrapped;
  }
}

async function cleanupE2eArtifacts(page) {
  try {
    const skRes = await page.request.get(`${BASE_URL}/api/skills-hub/skills`, { timeout: 120000 });
    if (skRes.ok()) {
      const skData = await skRes.json();
      for (const s of skData.skills || []) {
        if (String(s.slug || "").startsWith("e2e-")) {
          await page.request.delete(`${BASE_URL}/api/skills-hub/skills/${encodeURIComponent(s.id)}`, { timeout: 30000 });
        }
      }
    }
    const prRes = await page.request.get(`${BASE_URL}/api/skills-hub/profiles`, { timeout: 120000 });
    if (prRes.ok()) {
      const prData = await prRes.json();
      for (const p of prData.profiles || []) {
        if (String(p.slug || "").startsWith("e2e-") && !p.isDefault) {
          await page.request.delete(`${BASE_URL}/api/skills-hub/profiles/${encodeURIComponent(p.id)}`, { timeout: 30000 });
        }
      }
    }
  } catch (err) {
    console.warn("Cleanup warning:", err.message);
  }
}

async function main() {
  const executablePath = resolveExecutablePath();
  const browser = await chromium.launch({
    headless: true,
    ...(executablePath ? { executablePath } : {}),
  });
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await context.newPage();

  const consoleErrors = [];
  page.on("pageerror", (err) => consoleErrors.push(`pageerror: ${err.message}`));
  page.on("console", (msg) => {
    if (msg.type() === "error") consoleErrors.push(`console.error: ${msg.text()}`);
  });

  try {
    await runStep("authenticate", "POST /api/auth/login", async () => {
      const res = await page.request.post(`${BASE_URL}/api/auth/login`, {
        data: { password: PASSWORD },
      });
      if (!res.ok()) throw new Error(`login returned ${res.status()}`);
      return `status ${res.status()}`;
    });

    await runStep("registry render", 'nav[aria-label="Skills Hub views"]', async () => {
      await page.goto(`${BASE_URL}/dashboard/skills`, { waitUntil: "domcontentloaded", timeout: 30000 });
      await page.locator('nav[aria-label="Skills Hub views"]').waitFor({ timeout: 20000 });
      await page.getByText("Active skills").waitFor({ timeout: 20000 });
      await page.getByRole("button", { name: "New Skill" }).waitFor({ timeout: 15000 });
      return "Skills Registry rendered";
    });

    await runStep("import modal local scan", 'button:has-text("Import Local / URL") -> modal scan', async () => {
      await page.locator('button:has-text("Import Local / URL")').click();
      await page.getByText("Import Skills to Hub").waitFor({ timeout: 10000 });
      await page.getByText(/Found \d+ local skills/).waitFor({ timeout: 15000 });
      await page.keyboard.press("Escape");
      return "Import modal opened and scanned";
    });

    for (const slug of SKILL_SLUGS) {
      await runStep(`create test skill ${slug}`, 'button:has-text("New Skill") -> drawer Create skill', async () => {
        await page.locator('button:has-text("New Skill")').click();
        const slugInput = page.locator('input[placeholder="lowercase-hyphen-id"]');
        await slugInput.waitFor({ timeout: 10000 });
        await slugInput.fill(slug);
        await page.getByRole("button", { name: "Create skill" }).click();
        await page.locator(`code:text-is("${slug}")`).waitFor({ timeout: 60000 });
        return slug;
      });
    }

    await runStep("create profile with 2 skills + budget", 'Profiles tab -> New Profile modal', async () => {
      await page.locator('nav[aria-label="Skills Hub views"] button:has-text("Profiles")').click();
      await page.locator('button:has-text("New Profile")').click();
      await page.getByText("New skill profile").waitFor({ timeout: 10000 });
      const modal = page.locator('[role="dialog"]').last();
      await modal.getByRole("button", { name: "Clear", exact: true }).click();
      await modal.getByText("0 skills · ~0 tokens").waitFor({ timeout: 5000 });
      for (const slug of SKILL_SLUGS) {
        const toggle = modal.getByRole("switch", { name: `Include ${slug}` });
        await toggle.scrollIntoViewIfNeeded();
        await toggle.click();
      }
      await modal.locator('input[placeholder="Frontend Stack"]').fill(PROFILE_NAME);
      await modal.locator('input[placeholder="frontend"]').fill(PROFILE_SLUG);
      const footerBudget = modal.locator("span.tabular-nums").filter({ hasText: /skills · ~/ }).last();
      try {
        await modal.getByText(/2 skills · ~[\d,]+ tokens/).waitFor({ timeout: 5000 });
      } catch (e) {
        const actual = await footerBudget.innerText().catch(() => "<missing>");
        throw new Error(`${e.message} (actual footer text: ${JSON.stringify(actual)})`);
      }
      await modal.getByRole("button", { name: "Create profile" }).click();
      await page.locator(`code:text-is("${PROFILE_SLUG}")`).waitFor({ timeout: 15000 });
      return PROFILE_SLUG;
    });

    await runStep("harness dry-run sync inspection", 'Connect & Sync tab -> 1. Local Harness Symlink Sync', async () => {
      await page.locator('nav[aria-label="Skills Hub views"] button:has-text("Connect & Sync")').click();
      await page.getByText("1. Local Harness Symlink Sync").waitFor({ timeout: 10000 });
      await page.locator('button:has-text("Sync All Installed")').waitFor({ timeout: 10000 });
      const profileSelectOpt = page.locator(`option[value="${PROFILE_SLUG}"]`);
      const count = await profileSelectOpt.count();
      if (count < 1) throw new Error(`Profile ${PROFILE_SLUG} missing from harness profile selector`);
      return `${count} selector option(s) found`;
    });

    await runStep("delete test profile & e2e skills via UI", 'Delete buttons + ConfirmModal', async () => {
      await page.locator('nav[aria-label="Skills Hub views"] button:has-text("Profiles")').click();
      const profileCard = page.locator("div").filter({ has: page.locator(`code:text-is("${PROFILE_SLUG}")`) }).first();
      await profileCard.getByRole("button", { name: "Delete" }).first().click();
      await page.getByRole("button", { name: "Delete", exact: true }).last().click();
      await page.getByRole("heading", { name: PROFILE_NAME }).waitFor({ state: "detached", timeout: 60000 });

      await page.locator('nav[aria-label="Skills Hub views"] button:has-text("Skills Registry")').click();
      for (const slug of SKILL_SLUGS) {
        const row = page.locator("div.flex.flex-wrap.items-center.justify-between").filter({ has: page.locator(`code:text-is("${slug}")`) }).first();
        await row.getByRole("button", { name: "Delete" }).click();
        await page.getByRole("button", { name: "Delete", exact: true }).last().click();
        await page.locator(`code:text-is("${slug}")`).first().waitFor({ state: "detached", timeout: 60000 });
      }
      return "UI delete succeeded";
    });

    if (consoleErrors.length > 0) {
      console.log(`NOTE | ${consoleErrors.length} console/page error(s):`, consoleErrors.slice(0, 5));
    }
    console.log("ALL E2E STEPS PASSED");
  } finally {
    await cleanupE2eArtifacts(page);
    await browser.close();
  }
}

main().catch((err) => {
  console.error(err.message);
  process.exit(1);
});
