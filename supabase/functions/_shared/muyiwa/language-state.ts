// Conversation language locking. Three language dimensions are kept apart:
//   1. conversation language – the language Muyiwa replies in. Persistent: the
//      language of the last reply in this conversation, else of the trader's
//      most recent reply anywhere (their preference across new chats).
//   2. utterance language    – what one message was spoken/typed in (Gemini's
//      `language`, validated). It never switches the reply on its own.
//   3. entity language       – the origin of a name (Juwon, Chinedu, Aisha …).
//      Ignored here entirely: names are removed before any evidence is counted.
//
// The reply language changes only when the trader asks for it ("speak Yoruba
// from now on"), when nothing is established yet and the first message is
// clearly in one language, or — only with LANGUAGE_AUTO_SWITCH=on — when a
// message is long and clearly in another supported language.
import { replyLanguageCodes } from "./capabilities.ts";
import type { DetectedLang, Lang } from "./types.ts";

/** Languages Muyiwa can reply in, from the capability registry. Igbo and Hausa (beta) are listened to but not yet replied in. */
export const REPLY_LANGUAGES: readonly Lang[] = replyLanguageCodes();
/** Beta languages without replies yet, and languages with no support at all (tier 3). */
export type NoReplyLanguage = "ig" | "ha" | "fr" | "ar" | "sw" | "zh" | "es" | "pt" | "de" | "tw" | "ee";
export type RequestedLanguage = Lang | NoReplyLanguage;

export type LanguageSwitch = "explicit" | "initial" | "auto" | null;
export type LanguageState = {
  /** The language of this reply (= the conversation language after this turn). */
  response: Lang;
  /** What this message was in, as classified (may differ from the reply). */
  utterance: DetectedLang | "unclear";
  /** Why the reply language changed this turn, if it did. */
  switched: LanguageSwitch;
  /** Set when the trader asked for a language Muyiwa cannot reply in yet (beta) or at all (unsupported). */
  unsupported_request?: NoReplyLanguage;
};

// ── Explicit requests ("speak Yoruba", "talk Pidgin to me", "ẹ sọ Yoruba") ──
const LANG_WORDS: Record<string, RequestedLanguage> = {
  english: "en", oyinbo: "en", "oyinbo language": "en",
  pidgin: "pcm", "pidgin english": "pcm", "broken english": "pcm", "naija": "pcm",
  yoruba: "yo",
  igbo: "ig", hausa: "ha",
  // Tier 3: recognised as a request so the answer is honest, never "understood".
  french: "fr", arabic: "ar", swahili: "sw", chinese: "zh", mandarin: "zh", spanish: "es", portuguese: "pt", german: "de", twi: "tw", ewe: "ee",
};
const LANG_ALT = Object.keys(LANG_WORDS).sort((a, b) => b.length - a.length).map((w) => w.replace(/ /g, "\\s+")).join("|");
const REQUEST_PATTERNS = [
  // English / Pidgin: "speak/talk/reply/answer/respond/yarn/use (to me) (in) Yoruba"
  new RegExp(`\\b(?:speak|talk|reply|answer|respond|yarn|use|switch(?:\\s+to)?|change(?:\\s+to)?)\\s+(?:to\\s+me\\s+)?(?:in\\s+|with\\s+)?(${LANG_ALT})\\b`, "i"),
  // "in Yoruba from now on", "Yoruba only", "Yoruba please"
  new RegExp(`\\b(?:in\\s+)?(${LANG_ALT})\\s+(?:from\\s+now(?:\\s+on)?|only|please|abeg)\\b`, "i"),
  // Yoruba: "(ẹ) sọ Yoruba", "fi Yoruba ba mi sọrọ"
  new RegExp(`\\b(?:so|fi)\\s+(?:ede\\s+)?(${LANG_ALT})\\b`, "i"),
];

/** The language the trader explicitly asked Muyiwa to speak, or null. Deterministic; no model call. */
export function explicitLanguageRequest(text: string): RequestedLanguage | null {
  // Tone marks removed first ("ẹ sọ Yorùbá" → "e so yoruba"): \b only knows ASCII letters.
  const t = text.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
  for (const re of REQUEST_PATTERNS) {
    const m = re.exec(t);
    if (m) return LANG_WORDS[m[1].replace(/\s+/g, " ")] ?? null;
  }
  return null;
}

/** True when the message is only the language request (so Muyiwa just acknowledges it). */
export function isOnlyLanguageRequest(text: string): boolean {
  return explicitLanguageRequest(text) !== null && text.trim().split(/\s+/).length <= 10;
}

// ── Evidence from the whole message, names excluded ──────────────────────
/** Words that carry language, after removing names, numbers and amounts. */
export function contentWords(text: string, names: readonly (string | null | undefined)[]): string[] {
  const nameTokens = new Set(
    names.filter((n): n is string => !!n).flatMap((n) => n.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().split(/[^a-z]+/)).filter(Boolean),
  );
  return text
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .split(/[^a-z]+/)
    .filter((w) => w && !nameTokens.has(w) && !/^\d/.test(w) && w !== "k" && w !== "naira");
}

export const MIN_WORDS_FIRST = 3; // to set the language of a new conversation
export const MIN_WORDS_AUTO = 5; // to auto-switch an established one (only if enabled)

export type ResolveInput = {
  /** The conversation's language so far, or null if nothing is established anywhere. */
  established: Lang | null;
  /** Gemini's classification of this message (validated enum). */
  utterance: DetectedLang;
  text: string;
  /** Names in this message (customer, products) — never counted as language evidence. */
  names: readonly (string | null | undefined)[];
  autoSwitch: boolean;
};

export function resolveLanguage(input: ResolveInput): LanguageState {
  const fallback: Lang = input.established ?? "en";
  const requested = explicitLanguageRequest(input.text);
  if (requested) {
    if (!(REPLY_LANGUAGES as readonly string[]).includes(requested)) {
      return { response: fallback, utterance: input.utterance, switched: null, unsupported_request: requested as NoReplyLanguage };
    }
    return { response: requested as Lang, utterance: input.utterance, switched: requested === input.established ? null : "explicit" };
  }
  const words = contentWords(input.text, input.names);
  const clear = input.utterance !== "mixed" && REPLY_LANGUAGES.includes(input.utterance as Lang);
  const utterance: LanguageState["utterance"] = words.length < MIN_WORDS_FIRST ? "unclear" : input.utterance;
  if (input.established === null) {
    if (clear && words.length >= MIN_WORDS_FIRST) {
      return { response: input.utterance as Lang, utterance, switched: input.utterance === "en" ? null : "initial" };
    }
    return { response: "en", utterance, switched: null };
  }
  if (input.autoSwitch && clear && input.utterance !== input.established && words.length >= MIN_WORDS_AUTO) {
    return { response: input.utterance as Lang, utterance, switched: "auto" };
  }
  return { response: input.established, utterance, switched: null };
}

const NAMES: Record<RequestedLanguage, string> = {
  en: "English", pcm: "Pidgin", yo: "Yoruba", ig: "Igbo", ha: "Hausa",
  fr: "French", ar: "Arabic", sw: "Swahili", zh: "Chinese", es: "Spanish", pt: "Portuguese", de: "German", tw: "Twi", ee: "Ewe",
};
const BETA = new Set<RequestedLanguage>(["ig", "ha"]);

/** Acknowledgement of a language request, in the reply language. Pidgin/Yoruba wording needs native review. */
export function languageAck(ls: LanguageState): string {
  const l = ls.response;
  const cur = { en: "English", pcm: "Pidgin", yo: "Yorùbá" }[l];
  if (ls.unsupported_request && BETA.has(ls.unsupported_request)) {
    const n = NAMES[ls.unsupported_request];
    return {
      en: `${n} is in beta. You can speak ${n} to me and I'll listen, but I can't reply in ${n} yet, so my replies stay in ${cur}. Please check names and amounts on every card.`,
      pcm: `${n} still dey beta. You fit talk ${n} give me, I go listen, but I never fit reply for ${n} yet, so I go still reply for ${cur}. Abeg check names and money for every card.`,
      yo: `${n} si wa ni ipele idanwo (beta). E le so ${n} si mi, maa gbo, sugbon mi o tii le dahun ni ${n}, nitori naa maa dahun ni ${cur}. E jowo e ye oruko ati owo wo lori kaadi kookan.`,
    }[l];
  }
  if (ls.unsupported_request) {
    const n = NAMES[ls.unsupported_request];
    return {
      en: `I don't support ${n} yet. I work in English, Nigerian English and Yoruba, with Pidgin, Igbo and Hausa in beta. I'll keep replying in ${cur}.`,
      pcm: `I never sabi ${n} yet. I dey work for English, Naija English and Yoruba — Pidgin, Igbo and Hausa still dey beta. I go still reply for ${cur}.`,
      yo: `Mi o tii mo ${n}. Mo n sise ni Gẹ̀ẹ́sì ati Yorùbá — Pidgin, Igbo ati Hausa wa ni beta. Maa tesiwaju ni ${cur}.`,
    }[l];
  }
  return {
    en: "Okay — I'll reply in English from now on.",
    pcm: "No wahala — from now, I go dey reply you for Pidgin. (Pidgin still dey beta.)",
    yo: "O dara — lati isinyi lo, maa maa dahun ni Yorùbá.",
  }[l];
}
