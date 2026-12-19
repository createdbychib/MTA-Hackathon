// Language identification. It is not a separate model call: when routing is on,
// the first Gemini audio call (which already transcribes and interprets) also
// returns this `speech` block. Validation is tolerant: anything malformed
// becomes "unknown", which routes to the safe Gemini-only path.
import { isSpeechVariety, type SpeechVariety } from "./language-registry.ts";
import { SPEECH_VARIETIES } from "./language-registry.ts";

export const UNCERTAIN_KINDS = ["name", "amount", "quantity", "product", "other"] as const;
export type UncertainKind = (typeof UNCERTAIN_KINDS)[number];
/** A word Gemini says it may have misheard. A hint for routing, never a probability. */
export type UncertainSpan = { kind: UncertainKind; heard: string };

export type LanguageId = {
  primary: SpeechVariety;
  secondary: SpeechVariety | null;
  code_switching: boolean;
  uncertain: UncertainSpan[];
};

export const UNKNOWN_LANGUAGE: LanguageId = { primary: "unknown", secondary: null, code_switching: false, uncertain: [] };

/** Added to the voice JSON schema (as property `speech`) when routing is enabled. */
export const LANGUAGE_ID_JSON_SCHEMA = {
  type: "object",
  properties: {
    primary: { type: "string", enum: [...SPEECH_VARIETIES] },
    secondary: { anyOf: [{ type: "string", enum: [...SPEECH_VARIETIES] }, { type: "null" }] },
    code_switching: { type: "boolean" },
    uncertain: {
      type: "array",
      items: {
        type: "object",
        properties: { kind: { type: "string", enum: [...UNCERTAIN_KINDS] }, heard: { type: "string" } },
        required: ["kind", "heard"],
      },
    },
  },
  required: ["primary", "secondary", "code_switching", "uncertain"],
} as const;

export const LANGUAGE_ID_RULES = `
SPEECH (fill "speech" from how the trader SPOKE, not from the content):
- primary: standard_english (English without a Nigerian accent), nigerian_english (English with a Nigerian accent or Nigerian phrasing), nigerian_pidgin, yoruba, igbo, hausa, mixed (no clear main language), unknown (cannot tell).
- Do not assume a Nigerian speaker uses Nigerian English: choose what you actually hear.
- Decide from sentence structure and function words of the WHOLE utterance. Names of people, places and products never decide the language (a Yoruba name in an English sentence is still English). If the utterance is only a name or a few words, use unknown.
- secondary: another language clearly present, else null. code_switching: true if the trader switches language inside the turn.
- uncertain: every word in your transcript you are NOT sure you heard correctly, especially person names, amounts, quantities and products, with "heard" exactly as written in the transcript. Leave it empty if you are sure of everything.`;

const MAX_UNCERTAIN = 8;

export function validateLanguageId(raw: unknown): LanguageId {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return UNKNOWN_LANGUAGE;
  const o = raw as Record<string, unknown>;
  const primary = isSpeechVariety(o.primary) ? o.primary : "unknown";
  const secondary = isSpeechVariety(o.secondary) && o.secondary !== primary ? o.secondary : null;
  const uncertain: UncertainSpan[] = [];
  if (Array.isArray(o.uncertain)) {
    for (const u of o.uncertain.slice(0, MAX_UNCERTAIN)) {
      if (typeof u !== "object" || u === null) continue;
      const kind = (u as Record<string, unknown>).kind;
      const heard = (u as Record<string, unknown>).heard;
      if (typeof kind !== "string" || !(UNCERTAIN_KINDS as readonly string[]).includes(kind)) continue;
      if (typeof heard !== "string") continue;
      const h = heard.replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, 80);
      if (h) uncertain.push({ kind: kind as UncertainKind, heard: h });
    }
  }
  return { primary, secondary, code_switching: o.code_switching === true, uncertain };
}

/**
 * The variety the router acts on. A turn that switches languages is treated as
 * "mixed" unless the operator allows routing by the primary language
 * (SPEECH_CODESWITCH=primary) — NaijaLLM does not document code-switching.
 */
export function effectiveVariety(id: LanguageId, codeSwitch: "gemini" | "primary"): SpeechVariety {
  if (id.primary === "mixed" || id.primary === "unknown") return id.primary;
  if (id.code_switching && id.secondary && codeSwitch === "gemini") return "mixed";
  return id.primary;
}
