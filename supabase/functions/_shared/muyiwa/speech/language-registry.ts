// The one place that knows which speech varieties exist, which route each takes
// and which specialist language code (if any) it may be sent with.
// A model-generated string NEVER becomes an API parameter: Gemini returns a
// variety from a closed enum, the validator checks it, and only this table
// turns it into a NaijaLLM code.

export const SPEECH_VARIETIES = [
  "standard_english",
  "nigerian_english",
  "nigerian_pidgin",
  "yoruba",
  "igbo",
  "hausa",
  "mixed",
  "unknown",
] as const;
export type SpeechVariety = (typeof SPEECH_VARIETIES)[number];

/** Language codes NaijaLLM documents for speech-to-text. Pidgin is NOT among them. */
export const NAIJA_STT_CODES = ["en", "yo", "ig", "ha"] as const;
export type NaijaCode = (typeof NAIJA_STT_CODES)[number];

/** Routes A–G from the architecture spec; U = unknown/uncertain. */
export type RouteId = "A" | "B" | "C" | "D" | "E" | "F" | "G" | "U";

/**
 * always      – send the recording to the specialist for every turn of this variety
 * on_evidence – only when independent evidence says Gemini's transcript is suspect
 * never       – keep Gemini's transcript (no specialist exists or none is trusted)
 */
export type RoutePolicy = "always" | "on_evidence" | "never";
export const ROUTE_POLICIES: readonly RoutePolicy[] = ["always", "on_evidence", "never"];

type Entry = { route: RouteId; code: NaijaCode | null; policy: RoutePolicy };

export const LANGUAGE_REGISTRY: Readonly<Record<SpeechVariety, Entry>> = {
  standard_english: { route: "A", code: "en", policy: "on_evidence" }, // Gemini first; specialist only for a suspect name
  nigerian_english: { route: "B", code: "en", policy: "always" },
  yoruba: { route: "C", code: "yo", policy: "always" },
  igbo: { route: "D", code: "ig", policy: "always" },
  hausa: { route: "E", code: "ha", policy: "always" },
  nigerian_pidgin: { route: "F", code: null, policy: "never" }, // not a documented NaijaLLM STT language
  mixed: { route: "G", code: null, policy: "never" }, // code-switching support not documented
  unknown: { route: "U", code: null, policy: "never" }, // never force a language code
};

export function isSpeechVariety(v: unknown): v is SpeechVariety {
  return typeof v === "string" && (SPEECH_VARIETIES as readonly string[]).includes(v);
}

/** The specialist code for a variety, from this table only. */
export function naijaCodeFor(v: SpeechVariety): NaijaCode | null {
  return LANGUAGE_REGISTRY[v].code;
}

/** Final guard before any outbound request: only a documented code passes. */
export function assertNaijaCode(code: unknown): NaijaCode {
  if (typeof code !== "string" || !(NAIJA_STT_CODES as readonly string[]).includes(code)) {
    throw new Error("unsupported speech language code");
  }
  return code as NaijaCode;
}

/**
 * Per-variety policy overrides from the SPEECH_ROUTE_POLICY secret, e.g.
 * "nigerian_english=on_evidence,yoruba=always". Unknown names and values are
 * ignored. A variety with no specialist code can never be set above "never".
 */
export function parsePolicies(raw: string | null | undefined): Record<SpeechVariety, RoutePolicy> {
  const out = Object.fromEntries(SPEECH_VARIETIES.map((v) => [v, LANGUAGE_REGISTRY[v].policy])) as Record<SpeechVariety, RoutePolicy>;
  for (const part of (raw ?? "").split(",")) {
    const [k, val] = part.split("=").map((s) => s.trim().toLowerCase());
    if (!isSpeechVariety(k) || !ROUTE_POLICIES.includes(val as RoutePolicy)) continue;
    out[k] = LANGUAGE_REGISTRY[k].code ? (val as RoutePolicy) : "never";
  }
  return out;
}
