// Agent Skills metadata — single source of truth for /dashboard/skills page.
// Each skill = 1 raw GitHub URL the user copies and pastes to any AI agent.

const REPO = "decolua/9router";
const BRANCH = "master";
const SKILL_PATH = "skills";

export const SKILLS_REPO_URL = `https://github.com/${REPO}`;

// ─── Skills Hub operational limits (config-driven, never hardcoded) ───
// How many version snapshots are kept per skill for rollback.
export const SKILL_VERSION_RETENTION = 5;
// How long a remote update check result is reused before hitting the source again.
export const SKILL_UPDATE_CHECK_TTL_MIN = 10;
// Warn (never block) when a profile's enabled skills exceed this many chars.
export const SKILL_BUDGET_WARN_CHARS = 32000;
// A skill enabled but never picked in this many days is reported as dead.
export const SKILL_DEAD_DAYS_DEFAULT = 30;
export const SKILLS_RAW_BASE = `https://raw.githubusercontent.com/${REPO}/refs/heads/${BRANCH}/${SKILL_PATH}`;
export const SKILLS_BLOB_BASE = `https://github.com/${REPO}/blob/${BRANCH}/${SKILL_PATH}`;

export const SKILLS = [
  {
    id: "9router",
    name: "9Router (Entry)",
    description: "Setup + index of all capabilities. Start here — covers base URL, auth, model discovery, and links to every capability skill.",
    endpoint: null,
    icon: "hub",
    isEntry: true,
  },
  {
    id: "9router-chat",
    name: "Chat",
    description: "Chat / code-gen via OpenAI or Anthropic format with streaming.",
    endpoint: "/v1/chat/completions",
    icon: "chat",
  },
  {
    id: "9router-image",
    name: "Image Generation",
    description: "Text-to-image via DALL-E, Imagen, FLUX, MiniMax, SDWebUI…",
    endpoint: "/v1/images/generations",
    icon: "image",
  },
  {
    id: "9router-tts",
    name: "Text-to-Speech",
    description: "OpenAI / ElevenLabs / Edge / Google / Deepgram voices.",
    endpoint: "/v1/audio/speech",
    icon: "record_voice_over",
  },
  {
    id: "9router-stt",
    name: "Speech-to-Text",
    description: "Transcribe audio via OpenAI Whisper, Groq, Gemini, Deepgram, AssemblyAI…",
    endpoint: "/v1/audio/transcriptions",
    icon: "mic",
  },
  {
    id: "9router-embeddings",
    name: "Embeddings",
    description: "Vectors for RAG / semantic search via OpenAI, Gemini, Mistral…",
    endpoint: "/v1/embeddings",
    icon: "scatter_plot",
  },
  {
    id: "9router-web-search",
    name: "Web Search",
    description: "Web and X search via Tavily / Exa / Brave / Serper / SearXNG / Google PSE / You.com / Xquik.",
    endpoint: "/v1/search",
    icon: "search",
  },
  {
    id: "9router-web-fetch",
    name: "Web Fetch",
    description: "URL → markdown / text / HTML via Firecrawl, Jina, Tavily, Exa.",
    endpoint: "/v1/web/fetch",
    icon: "language",
  },
];

export const FEYNMAN_RESEARCH_SKILLS = [
  {
    id: "alpha-research",
    name: "Alpha Research",
    description: "Search, read, and query research papers via alpha_* and science_database_search MCP tools.",
    pack: "feynman-research",
    sourceDir: "skills/feynman/alpha-research",
    upstreamSource: "Companion-Inc/feynman",
    upstreamLicense: "MIT",
  },
  {
    id: "autoresearch",
    name: "Autoresearch Loop",
    description: "Bounded experiment optimization loop against a benchmark metric with baseline tracking and reverts.",
    pack: "feynman-research",
    sourceDir: "skills/feynman/autoresearch",
    upstreamSource: "Companion-Inc/feynman",
    upstreamLicense: "MIT",
  },
  {
    id: "deep-research",
    name: "Deep Research",
    description: "Source-heavy investigation producing a cited research brief with verification and provenance sidecar.",
    pack: "feynman-research",
    sourceDir: "skills/feynman/deep-research",
    upstreamSource: "Companion-Inc/feynman",
    upstreamLicense: "MIT",
  },
  {
    id: "docker",
    name: "Docker Research Env",
    description: "Containerized experiment setup for reproducible ML and scientific replication runs.",
    pack: "feynman-research",
    sourceDir: "skills/feynman/docker",
    upstreamSource: "Companion-Inc/feynman",
    upstreamLicense: "MIT",
  },
  {
    id: "eli5",
    name: "ELI5 Research",
    description: "Explain dense papers or technical results in plain language with concrete analogies and honest caveats.",
    pack: "feynman-research",
    sourceDir: "skills/feynman/eli5",
    upstreamSource: "Companion-Inc/feynman",
    upstreamLicense: "MIT",
  },
  {
    id: "literature-review",
    name: "Literature Review",
    description: "Primary-source survey mapping consensus, disagreements, trajectories, and open research questions.",
    pack: "feynman-research",
    sourceDir: "skills/feynman/literature-review",
    upstreamSource: "Companion-Inc/feynman",
    upstreamLicense: "MIT",
  },
  {
    id: "ml-training-recipe",
    name: "ML Training Recipe",
    description: "Find ranked, implementable ML training recipes grounded in papers, Hugging Face datasets, and code.",
    pack: "feynman-research",
    sourceDir: "skills/feynman/ml-training-recipe",
    upstreamSource: "Companion-Inc/feynman",
    upstreamLicense: "MIT",
  },
  {
    id: "paper-code-audit",
    name: "Paper-Code Audit",
    description: "Compare paper claims, hyperparameters, and metrics against public code to surface mismatches.",
    pack: "feynman-research",
    sourceDir: "skills/feynman/paper-code-audit",
    upstreamSource: "Companion-Inc/feynman",
    upstreamLicense: "MIT",
  },
  {
    id: "paper-writing",
    name: "Paper Writing",
    description: "Turn verified research notes into a structured paper draft with equations, tables, and citations.",
    pack: "feynman-research",
    sourceDir: "skills/feynman/paper-writing",
    upstreamSource: "Companion-Inc/feynman",
    upstreamLicense: "MIT",
  },
  {
    id: "pdf-explore",
    name: "PDF Explore",
    description: "Cross-check methods, figures, tables, accessions, and citations across multi-page scientific PDFs.",
    pack: "feynman-research",
    sourceDir: "skills/feynman/pdf-explore",
    upstreamSource: "Companion-Inc/feynman",
    upstreamLicense: "MIT",
  },
  {
    id: "preview",
    name: "Research Preview",
    description: "Render Markdown or LaTeX research artifacts to HTML or PDF previews while keeping Markdown canonical.",
    pack: "feynman-research",
    sourceDir: "skills/feynman/preview",
    upstreamSource: "Companion-Inc/feynman",
    upstreamLicense: "MIT",
  },
  {
    id: "replication",
    name: "Paper Replication",
    description: "Design a grounded paper/benchmark replication plan and execute only after explicit environment confirmation.",
    pack: "feynman-research",
    sourceDir: "skills/feynman/replication",
    upstreamSource: "Companion-Inc/feynman",
    upstreamLicense: "MIT",
  },
  {
    id: "research-review",
    name: "Research Review",
    description: "Constructive peer-style critique with severity levels (Critical/Major/Minor) and reproducibility checks.",
    pack: "feynman-research",
    sourceDir: "skills/feynman/research-review",
    upstreamSource: "Companion-Inc/feynman",
    upstreamLicense: "MIT",
  },
  {
    id: "session-log",
    name: "Research Session Log",
    description: "Write a durable research diary entry capturing findings, decisions, artifacts, and open questions.",
    pack: "feynman-research",
    sourceDir: "skills/feynman/session-log",
    upstreamSource: "Companion-Inc/feynman",
    upstreamLicense: "MIT",
  },
  {
    id: "session-search",
    name: "Research Session Search",
    description: "Search prior research logs, artifacts, and 9Router memories before starting overlapping work.",
    pack: "feynman-research",
    sourceDir: "skills/feynman/session-search",
    upstreamSource: "Companion-Inc/feynman",
    upstreamLicense: "MIT",
  },
  {
    id: "source-comparison",
    name: "Source Comparison",
    description: "Compare papers, methods, or tools across multiple sources into a grounded comparison matrix.",
    pack: "feynman-research",
    sourceDir: "skills/feynman/source-comparison",
    upstreamSource: "Companion-Inc/feynman",
    upstreamLicense: "MIT",
  },
];

export const SKILL_PACKS = {
  core: {
    id: "core",
    name: "9Router Core Skills",
    description: "Built-in API skills for 9Router endpoints (chat, image, TTS, STT, embeddings, search, fetch).",
    skills: SKILLS,
  },
  "feynman-research": {
    id: "feynman-research",
    name: "Feynman Research Pack",
    description: "16 self-contained scientific research workflows adapted from Companion-Inc/feynman (MIT).",
    skills: FEYNMAN_RESEARCH_SKILLS,
  },
};

export function getSkillRawUrl(id) {
  return `${SKILLS_RAW_BASE}/${id}/SKILL.md`;
}

export function getSkillBlobUrl(id) {
  return `${SKILLS_BLOB_BASE}/${id}/SKILL.md`;
}
