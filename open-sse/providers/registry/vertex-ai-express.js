export default {
  id: "vertex-ai-express",
  alias: "vertex-ai-express",
  category: "freeTier",
  freeTier: true,
  authType: "apikey",
  serviceKinds: ["llm"],
  display: {
    name: "Google Vertex AI express mode (Gemini Enterprise Agent Platform)",
    notice: "Gemini 2.5 models: 10 RPM; Gemini 3 models: dynamic limits · Free-tier quotas (per model)",
  },
  transport: {
    // Vertex AI express mode (Gemini Enterprise): global endpoint, no project/location.
    // Auth: x-goog-api-key header. URL shape: {baseUrl}/{model}:generateContent
    baseUrl: `${process.env.VITE_VERTEX_BASE_URL || "https://aiplatform.googleapis.com/v1/publishers/google/models"}`,
    format: "gemini",
    auth: {
      apiKey: {
        header: "x-goog-api-key",
        scheme: "raw",
      },
      oauth: {
        header: "Authorization",
        scheme: "bearer",
      },
    },
  },
  models: [
    { id: "gemini-3.8-flash", name: "Gemini 3.8 Flash" },
    { id: "gemini-3.7-flash", name: "Gemini 3.7 Flash" },
    { id: "gemini-3.6-flash", name: "Gemini 3.6 Flash" },
    { id: "gemini-3.5-flash-lite", name: "Gemini 3.5 Flash Lite" },
    { id: "gemini-3.1-pro-preview", name: "Gemini 3.1 Pro Preview" },
    { id: "gemini-3.1-flash-lite-preview", name: "Gemini 3.1 Flash Lite Preview" },
    { id: "gemini-3-flash-preview", name: "Gemini 3 Flash Preview" },
    { id: "gemini-2.5-flash-lite", name: "Gemini 2.5 Flash Lite" },
    { id: "gemma-4-31b-it", name: "Gemma 4 31B IT" },
  ],
};