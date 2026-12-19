// Prototype 1.5: notes the trader explicitly asks Muyiwa to remember, and recalling them.
//
// This is NOT the ledger. A note ("Juwon pays on Fridays") is the trader's own sentence, stored
// as written; money, quantities and balances are always read from the database, never from a note.
// Whole-message rules only (English; Yoruba falls through to the model): a longer or unusual
// sentence is never turned into a memory by accident.
import { t } from "./i18n.ts";
import type { AssistantData, Lang, MuyiwaStore } from "./types.ts";

const NAME = String.raw`([a-z][a-z.'-]*(?:\s+[a-z][a-z.'-]*){0,2})`;
const REMEMBER = /^(?:please\s+)?(?:remember|note|make a note|take note|keep in mind)(?:\s+that)?[:,]?\s+(.{6,300})$/i;
const RECALL_ABOUT = new RegExp(String.raw`^(?:what|wetin)\s+(?:did|have)\s+i\s+(?:tell|told|say|said)\s+you\s+about\s+${NAME}$|^what\s+(?:do|did)\s+you\s+(?:remember|know)\s+about\s+${NAME}$|^(?:show|give)\s+(?:me\s+)?(?:my\s+)?notes?\s+(?:on|about|for)\s+${NAME}$`, "i");
const RECALL_ALL = /^(?:what|which)\s+(?:notes|things)\s+(?:did\s+i\s+(?:tell|ask)\s+you\s+to\s+remember|have\s+i\s+(?:told|asked)\s+you)$|^(?:show|list)\s+(?:my\s+)?notes$|^what\s+do\s+you\s+remember$/i;
const DISCUSSED = /^what\s+(?:did\s+we|have\s+we)\s+(?:discuss|talk(?:ed)?\s+about|do)(?:\s+(?:previously|before|earlier|last time|yesterday))?$|^what\s+did\s+we\s+(?:discuss|talk about)\s+(?:last time|previously|before)$|^(?:remind\s+me\s+)?what\s+we\s+(?:discussed|talked about)(?:\s+(?:previously|before|last time))?$/i;

const clean = (s: string) => s.trim().replace(/[?.!]+$/, "").replace(/^(hey\s+)?muyiwa[,:]?\s+/i, "").replace(/\s+/g, " ").trim();

/** Words that are about a customer: "Juwon pays on Fridays" → subject "Juwon". Best effort; null = a general note. */
function subjectOf(body: string): string | null {
  const m = /^([A-Z][a-z]{1,20}(?:\s[A-Z][a-z]{1,20})?)(?:'s)?\s+(?:is|are|pays?|prefers?|likes?|always|never|usually|only|buys?|takes?|will|wants?|has|lives?|works?)\b/.exec(body.trim());
  return m ? m[1] : null;
}

export type MemoryKind = { kind: "remember"; body: string } | { kind: "recall"; subject: string | null } | { kind: "digest" };

export function parseMemory(text: string): MemoryKind | null {
  const s = clean(text);
  if (s.length > 320) return null;
  const r = REMEMBER.exec(s);
  if (r) return { kind: "remember", body: r[1].trim() };
  const a = RECALL_ABOUT.exec(s);
  if (a) return { kind: "recall", subject: (a[1] ?? a[2] ?? a[3]).trim() };
  if (RECALL_ALL.test(s)) return { kind: "recall", subject: null };
  if (DISCUSSED.test(s)) return { kind: "digest" };
  return null;
}

type Reply = { text: string; data: AssistantData };
const info = (lang: Lang, text: string, memory?: AssistantData["memory"]): Reply => ({ text, data: { type: "info", language: lang, speech: text, ...(memory ? { memory } : {}) } });

export async function memoryOutcome(store: MuyiwaStore, conversationId: string, words: string, lang: Lang): Promise<Reply | null> {
  const m = parseMemory(words);
  if (!m) return null;
  if (m.kind === "remember") {
    if (!store.addMemory) return null;
    const subject = subjectOf(m.body);
    const ok = await store.addMemory(conversationId, subject, m.body);
    return ok
      ? info(lang, t(lang, "memory_saved", { note: m.body }), { kind: "saved", items: [{ subject, body: m.body }] })
      : { text: t(lang, "memory_failed"), data: { type: "error", language: lang, speech: null } };
  }
  if (m.kind === "recall") {
    if (!store.memories) return null;
    const rows = await store.memories(m.subject, 5);
    if (!rows.length) return info(lang, m.subject ? t(lang, "memory_none_about", { name: m.subject }) : t(lang, "memory_none"));
    return info(lang, m.subject ? t(lang, "memory_about", { name: m.subject }) : t(lang, "memory_all"), { kind: "recalled", items: rows.map((r) => ({ subject: r.subject, body: r.body, at: r.at })) });
  }
  if (!store.conversationDigests) return null;
  const d = await store.conversationDigests(conversationId, 3);
  if (!d.length) return info(lang, t(lang, "digest_none"));
  const lines = d.map((c) => {
    const when = new Intl.DateTimeFormat("en-NG", { day: "numeric", month: "short", timeZone: "Africa/Lagos" }).format(new Date(c.updated_at));
    const bits = [c.title ? `“${c.title.slice(0, 50)}”` : "a chat", c.saved_count ? `${c.saved_count} ${c.saved_count === 1 ? "record" : "records"} saved` : null, c.customers.length ? c.customers.slice(0, 3).join(", ") : null].filter(Boolean);
    return `${when}: ${bits.join(" · ")}`;
  });
  return info(lang, `${t(lang, "digest_intro")}\n${lines.map((l) => `• ${l}`).join("\n")}\n${t(lang, "digest_foot")}`);
}
