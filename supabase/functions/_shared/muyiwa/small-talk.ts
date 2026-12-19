// Simple social turns answered WITHOUT a model call ("thanks", "are you there?",
// "what can you do?", "good morning"). Whole-message matches only, so anything
// with business content ("thanks, Tunde paid 5k") still goes to the real
// pipeline. Never claims to have looked anything up.
import type { Lang } from "./types.ts";

export type SmallTalk = "greeting" | "thanks" | "presence" | "capabilities" | "goodbye";

const PATTERNS: [SmallTalk, Lang, RegExp][] = [
  ["greeting", "en", /^(hi|hello|hey|hey there|hi there|hello there|good (morning|afternoon|evening|day)|how are you|how are you doing|hows it going)$/],
  ["greeting", "pcm", /^(how far|how you dey|wetin dey happen|how body)$/],
  ["greeting", "yo", /^(e kaaro|e kaasan|e kaale|bawo ni|e nle|e pele)$/],
  ["thanks", "en", /^(thanks|thank you|thank you so much|thanks a lot|ok thanks|okay thanks)$/],
  ["thanks", "pcm", /^(tanks|tank you|thank you o|i hail|well done)$/],
  ["thanks", "yo", /^(e se|o se|e se gan|e se o|ese)$/],
  ["presence", "en", /^(are you there|you there|can you hear me|are you listening)$/],
  ["presence", "pcm", /^(you dey there|you dey hear me)$/],
  ["presence", "yo", /^(se o wa nibe|se e wa nibe|se o n gbo mi)$/],
  ["capabilities", "en", /^(what can you do|help|what do you do|how can you help me|how do i use this)$/],
  ["capabilities", "pcm", /^(wetin you fit do|wetin you dey do|how you fit help me)$/],
  ["capabilities", "yo", /^(kini o le se|kini e le se|bawo ni e se le ran mi lowo)$/],
  ["goodbye", "en", /^(bye|goodbye|good night|see you|see you later)$/],
  ["goodbye", "pcm", /^(i dey go|later|make we see later)$/],
  ["goodbye", "yo", /^(o daabo|o dabo|o di igba|o di ola)$/],
];

export function normalizeSmallTalk(text: string): string {
  return text
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, " ") // digits kept: a number means business content
    .replace(/\s+/g, " ")
    .trim();
}

/** The kind of small talk and the language it was said in, or null. */
export function detectSmallTalk(text: string): { kind: SmallTalk; lang: Lang } | null {
  // Fillers and the assistant's name around a greeting ("Um, hey Muyiwa, good morning o") answer instantly too.
  const t = normalizeSmallTalk(text)
    .replace(/\b(um+|uh+|erm|ehn|ah+|oh+|o|oya|abeg|please|sir|ma)\b/g, " ")
    .replace(/\b(muyiwa|mta)\b/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^(hey|hi|hello) (?=(good|how|what|are|can|thanks|thank))/, "");
  if (!t || t.split(" ").length > 7) return null;
  for (const [kind, lang, re] of PATTERNS) if (re.test(t)) return { kind, lang };
  return null;
}
