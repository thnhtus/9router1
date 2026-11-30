export default {
  id: "gemini-web",
  priority: 220,
  alias: "gemini-web",
  aliases: [
    "gweb",
  ],
  uiAlias: "gemini-web",
  display: {
    name: "Gemini Web",
    icon: "auto_awesome",
    color: "#4285F4",
    textIcon: "GW",
    website: "https://gemini.google.com",
  },
  category: "webCookie",
  authType: "cookie",
  serviceKinds: ["llm", "image"],
  authHint: "Paste your __Secure-1PSID (and __Secure-1PSIDTS) cookie value(s) from gemini.google.com",
  transport: {
    baseUrl: "https://gemini.google.com/app",
    format: "openai",
    authType: "cookie",
  },
  // `supportsReasoning` is omitted deliberately: the executor drives the
  // gemini.google.com web UI by typing a prompt, so it has no thinking-budget
  // control to set and never surfaces `reasoning_content`. Tool calling is
  // prompt-emulated only (translator/webTools.js), never native.
  //
  // This list is a FALLBACK, not the source of truth. The dashboard reloads the
  // real mode-picker rows from the connected account's own session through
  // /api/providers/<id>/models (open-sse/services/geminiWebModels.js), so a
  // Google rename or a new mode shows up there without a code change. Ids stay
  // canonical (`gemini-web-hydrogen` survives "Everyday help" renaming) because
  // modeSelection.js matches rows by canonical id first. Only these ids matter
  // for requests on an account whose picker cannot be read.
  models: [
    { id: "gemini-web-auto", name: "Gemini Web (Auto)" },
    { id: "gemini-web-hydrogen", name: "Gemini Web (Everyday help)" },
    { id: "gemini-web-neon", name: "Gemini Web (Deeper analysis)" },
    { id: "gemini-image", name: "Gemini Image (web)", params: ["n", "size"], kind: "image" },
  ],
};
