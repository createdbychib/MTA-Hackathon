// The single registry of what Muyiwa can do in each language. Shared by the
// Edge Function (language decisions) and the app (language panel, labels), so
// availability changes in one place without touching the interface.
//
// Every capability says HOW it is known, never more than that:
//   "live"  – checked against the real provider by Chib
//   "unit"  – implemented and covered by automated tests with scripted providers
//   "none"  – not available
// As of 2026-12-17 nothing speech-related has been verified live, so no entry is "live".

export type Verified = "live" | "unit" | "none";
export type Tier = "primary" | "beta" | "unsupported";
export type CapabilityLang = "en" | "en-NG" | "yo" | "pcm" | "ig" | "ha";

export type LanguageCapability = {
  id: CapabilityLang;
  name: string;
  tier: Tier;
  /** Speech-to-text providers that accept this language. */
  stt: { gemini: Verified; naijallm: Verified };
  /** Gemini turns a message in this language into an action (typed eval: en/pcm/yo 26/26 live, Dec 16). */
  understanding: Verified;
  /** Muyiwa can REPLY in this language (reviewed templates exist). */
  replies: Verified;
  /** Text-to-speech providers that can speak replies in this language. */
  tts: { gemini: Verified; naijallm: Verified };
  codeSwitching: Verified;
  /** One honest line shown to traders. */
  note: string;
};

export const LANGUAGE_CAPABILITIES: readonly LanguageCapability[] = [
  {
    id: "en", name: "English", tier: "primary",
    stt: { gemini: "unit", naijallm: "unit" }, understanding: "live", replies: "live",
    tts: { gemini: "unit", naijallm: "unit" }, codeSwitching: "unit",
    note: "Fully supported.",
  },
  {
    id: "en-NG", name: "Nigerian English", tier: "primary",
    stt: { gemini: "unit", naijallm: "unit" }, understanding: "live", replies: "live",
    tts: { gemini: "unit", naijallm: "unit" }, codeSwitching: "unit",
    note: "Fully supported. Recordings can be re-checked by a Nigerian speech model.",
  },
  {
    id: "yo", name: "Yoruba", tier: "primary",
    stt: { gemini: "unit", naijallm: "unit" }, understanding: "live", replies: "unit",
    tts: { gemini: "none", naijallm: "unit" }, codeSwitching: "unit",
    note: "Supported. Spoken Yoruba replies need the NaijaLLM voice.",
  },
  {
    id: "pcm", name: "Nigerian Pidgin", tier: "beta",
    stt: { gemini: "unit", naijallm: "none" }, understanding: "live", replies: "unit",
    tts: { gemini: "unit", naijallm: "none" }, codeSwitching: "unit",
    note: "Beta. Replies in Pidgin; spoken Pidgin is off until native speakers approve it.",
  },
  {
    id: "ig", name: "Igbo", tier: "beta",
    stt: { gemini: "unit", naijallm: "unit" }, understanding: "unit", replies: "none",
    tts: { gemini: "none", naijallm: "unit" }, codeSwitching: "none",
    note: "Beta. Muyiwa can listen to Igbo but replies in your reply language for now.",
  },
  {
    id: "ha", name: "Hausa", tier: "beta",
    stt: { gemini: "unit", naijallm: "unit" }, understanding: "unit", replies: "none",
    tts: { gemini: "none", naijallm: "unit" }, codeSwitching: "none",
    note: "Beta. Muyiwa can listen to Hausa but replies in your reply language for now.",
  },
];

export function capability(id: CapabilityLang): LanguageCapability {
  return LANGUAGE_CAPABILITIES.find((c) => c.id === id)!;
}

/** Languages Muyiwa can reply in, derived from the registry (the reply-language codes). */
export function replyLanguageCodes(): ("en" | "pcm" | "yo")[] {
  const out = new Set<"en" | "pcm" | "yo">();
  for (const c of LANGUAGE_CAPABILITIES) {
    if (c.replies === "none") continue;
    out.add(c.id === "en-NG" ? "en" : (c.id as "en" | "pcm" | "yo"));
  }
  return [...out];
}

export const TIER_LABEL: Record<Tier, string> = { primary: "Supported", beta: "Beta", unsupported: "Not supported yet" };
