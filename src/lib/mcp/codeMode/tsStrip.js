// Shared TypeScript stripping for Code Mode sandboxes.
// Uses sucrase (pure JS, works on Node 18+) with node:module stripTypeScriptTypes fallback.

import { TS_STRIP } from "./limits.js";

let sucraseTransform = null;
let sucraseChecked = false;

async function getSucrase() {
  if (sucraseChecked) return sucraseTransform;
  sucraseChecked = true;
  try {
    const mod = await import("sucrase");
    sucraseTransform = mod.transform || mod.default?.transform || null;
  } catch {
    sucraseTransform = null;
  }
  return sucraseTransform;
}

/**
 * Strip TypeScript syntax from a Code Mode snippet so any JS sandbox can execute it.
 * Wraps the body in an async function so top-level `await` and `return` stay valid.
 * @param {string} code
 * @param {{ stripTs?: boolean }} [opts]
 * @returns {Promise<{ ok: true, code: string } | { ok: false, error: { code: string, message: string } }>}
 */
export async function prepareCode(code, { stripTs = TS_STRIP } = {}) {
  if (!stripTs) return { ok: true, code };

  const wrapped = `async function __cm_entry__() {\n${code}\n}\n`;
  const transform = await getSucrase();

  try {
    let out;
    if (transform) {
      out = transform(wrapped, {
        transforms: ["typescript"],
        disableESTransforms: true,
      }).code;
    } else {
      const { stripTypeScriptTypes } = await import("node:module");
      if (typeof stripTypeScriptTypes !== "function") {
        return { ok: true, code };
      }
      out = stripTypeScriptTypes(wrapped, { mode: "transform" });
    }
    return { ok: true, code: `${out}\nreturn __cm_entry__();` };
  } catch (e) {
    return {
      ok: false,
      error: {
        code: "SYNTAX_ERROR",
        message: String(e?.message || e),
      },
    };
  }
}
