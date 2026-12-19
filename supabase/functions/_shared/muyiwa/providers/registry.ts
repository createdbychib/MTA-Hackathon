// What each provider can do, and whether MTA actually uses it for that. Documentation
// in code: the router's chains (router.ts) follow this table, and the docs quote it.
// "integrated" means wired into a real request path; "verified" is how it is known to work.
import type { Capability, ProviderId } from "./contracts.ts";

export type ProviderEntry = {
  id: ProviderId;
  capabilities: Partial<Record<Capability, { integrated: boolean; note: string }>>;
  /** Secrets that switch it on (names only). */
  secrets: string[];
  verified: "live" | "unit" | "docs_only" | "none";
};

export const PROVIDERS: readonly ProviderEntry[] = [
  {
    id: "gemini",
    secrets: ["GEMINI_API_KEY", "GEMINI_MODEL", "GEMINI_TTS_MODEL"],
    verified: "live", // typed chat confirmed live by Chib (Dec 16); voice/TTS not yet
    capabilities: {
      audio_understanding: { integrated: true, note: "One call: transcript + interpretation of a voice turn." },
      language_id: { integrated: true, note: "With SPEECH_ROUTING=on, same call." },
      structured_extraction: { integrated: true, note: "Primary for typed messages." },
      text_generation: { integrated: true, note: "Narration of database facts (numbers checked by code)." },
      search: { integrated: true, note: "Live information when LIVE_INFO_ENABLED=true." },
      tts: { integrated: true, note: "Spoken replies (Stage A diagnosis still open)." },
      streaming: { integrated: false, note: "Not used: replies are request/response." },
    },
  },
  {
    id: "groq",
    secrets: ["GROQ_API_KEY", "GROQ_MODEL", "GROQ_STT_MODEL"],
    verified: "docs_only",
    capabilities: {
      structured_extraction: { integrated: true, note: "Fallback 1 for typed messages (JSON mode)." },
      text_generation: { integrated: true, note: "Fallback 1 for narration." },
      transcription: { integrated: true, note: "Whisper fallback when Gemini cannot hear a voice turn." },
    },
  },
  {
    id: "openrouter",
    secrets: ["OPENROUTER_API_KEY", "OPENROUTER_MODEL", "AI_COST_POLICY", "OPENROUTER_BUDGET_USD"],
    verified: "docs_only",
    capabilities: {
      structured_extraction: { integrated: true, note: "Fallback 2; ':free' models only unless AI_COST_POLICY=budgeted (≤ $8, expires)." },
      text_generation: { integrated: true, note: "Fallback 2 for narration." },
    },
  },
  {
    id: "naijallm",
    secrets: ["NAIJA_ASR_KEY", "SPEECH_ROUTING", "TTS_PROVIDERS"],
    verified: "unit",
    capabilities: {
      transcription: { integrated: true, note: "Specialist re-hearing for Nigerian English, Yoruba, Igbo, Hausa (speech routing)." },
      tts: { integrated: true, note: "Optional voice, the only one for Yoruba." },
    },
  },
  {
    id: "plotweaver",
    secrets: [],
    verified: "none",
    capabilities: {
      transcription: { integrated: false, note: "Advertises Nigerian-language ASR; no public API contract found (Dec 18), so not wired." },
      translation: { integrated: false, note: "Advertised; not wired for the same reason." },
      tts: { integrated: false, note: "Advertised; not wired." },
    },
  },
];
