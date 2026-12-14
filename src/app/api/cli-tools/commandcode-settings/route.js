"use server";

import { NextResponse } from "next/server";
import { resolveCliApiKey } from "../resolveApiKey.js";
import { exec } from "child_process";
import { promisify } from "util";
import fs from "fs/promises";
import path from "path";
import os from "os";

const execAsync = promisify(exec);

// CommandCode BYOK providers live in ~/.commandcode/providers.json; the active
// model / CLI settings live in ~/.commandcode/config.json.
const PROVIDER_ID = "9router";
const getDataDir = () => path.join(os.homedir(), ".commandcode");
const getProvidersPath = () => path.join(getDataDir(), "providers.json");
const getConfigPath = () => path.join(getDataDir(), "config.json");

const checkInstalled = async () => {
  try {
    const isWindows = os.platform() === "win32";
    await execAsync(isWindows ? "where commandcode" : "which commandcode", { windowsHide: true });
    return true;
  } catch {
    try {
      await fs.access(getConfigPath());
      return true;
    } catch {
      return false;
    }
  }
};

// Tolerate JSONC (trailing commas) and treat unparseable files as "no config"
// rather than failing the whole status check.
const readJson = async (filePath) => {
  try {
    const content = await fs.readFile(filePath, "utf-8");
    return JSON.parse(content.replace(/,(\s*[}\]])/g, "$1"));
  } catch {
    return null;
  }
};

const writeJson = async (filePath, data) => {
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  await fs.writeFile(filePath, JSON.stringify(data, null, 2), "utf-8");
};

const v1 = (baseUrl) => (baseUrl.endsWith("/v1") ? baseUrl : `${baseUrl}/v1`);

// GET - report CLI presence + current 9router provider entry
export async function GET() {
  try {
    const installed = await checkInstalled();
    if (!installed) {
      return NextResponse.json({
        installed: false,
        config: null,
        message: "CommandCode CLI is not installed",
      });
    }

    const providers = await readJson(getProvidersPath());
    const config = await readJson(getConfigPath());
    const provider = providers?.provider?.[PROVIDER_ID] || null;

    return NextResponse.json({
      installed: true,
      has9Router: !!provider?.baseURL,
      configPath: getProvidersPath(),
      commandcode: {
        baseURL: provider?.baseURL || null,
        models: Object.keys(provider?.models || {}),
        activeModel: typeof config?.model === "string" && config.model.startsWith(`${PROVIDER_ID}/`)
          ? config.model.slice(PROVIDER_ID.length + 1)
          : null,
      },
    });
  } catch (error) {
    console.log("Error checking commandcode settings:", error);
    return NextResponse.json({ error: "Failed to check commandcode settings" }, { status: 500 });
  }
}

// POST - add/update the 9router BYOK provider (multi-model supported)
export async function POST(request) {
  try {
    const { baseUrl, apiKey, model, models, activeModel } = await request.json();
    const modelsArray = Array.isArray(models) ? models.slice() : (typeof model === "string" ? [model] : []);
    if (!baseUrl || modelsArray.length === 0) {
      return NextResponse.json({ error: "baseUrl and at least one model are required" }, { status: 400 });
    }

    const keyToUse = await resolveCliApiKey(apiKey);
    const providersPath = getProvidersPath();
    const providers = (await readJson(providersPath)) || {};
    providers.provider = providers.provider || {};

    const existing = providers.provider[PROVIDER_ID] || {};
    providers.provider[PROVIDER_ID] = {
      ...existing,
      name: existing.name || "9Router",
      // OpenAI-compatible wire; 9Router speaks /chat/completions.
      api: existing.api || "openai-completions",
      baseURL: v1(baseUrl),
      apiKey: keyToUse || false,
      models: { ...(existing.models || {}), ...Object.fromEntries(modelsArray.map((m) => [m, {}])) },
      // 9Router is a local gateway the operator controls: safe for CMD_ZDR=1 runs.
      zdr: true,
    };

    await writeJson(providersPath, providers);

    // Point the active model at the provider unless the caller opts out.
    const finalActive = activeModel === "" ? null : (activeModel || modelsArray[0]);
    if (finalActive) {
      const config = (await readJson(getConfigPath())) || {};
      config.model = `${PROVIDER_ID}/${finalActive}`;
      await writeJson(getConfigPath(), config);
    }

    return NextResponse.json({
      success: true,
      message: "CommandCode settings applied successfully!",
      configPath: providersPath,
    });
  } catch (error) {
    console.log("Error applying commandcode settings:", error);
    return NextResponse.json({ error: "Failed to apply settings" }, { status: 500 });
  }
}

// DELETE - remove the 9router provider and its active model
export async function DELETE() {
  try {
    const providersPath = getProvidersPath();
    const providers = await readJson(providersPath);
    if (providers?.provider?.[PROVIDER_ID]) {
      delete providers.provider[PROVIDER_ID];
      if (Object.keys(providers.provider).length === 0) delete providers.provider;
      await writeJson(providersPath, providers);
    }

    const configPath = getConfigPath();
    const config = await readJson(configPath);
    if (typeof config?.model === "string" && config.model.startsWith(`${PROVIDER_ID}/`)) {
      delete config.model;
      await writeJson(configPath, config);
    }

    return NextResponse.json({ success: true, message: "9Router removed from CommandCode" });
  } catch (error) {
    console.log("Error resetting commandcode settings:", error);
    return NextResponse.json({ error: "Failed to reset settings" }, { status: 500 });
  }
}
