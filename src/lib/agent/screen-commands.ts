// Screen commands Muyiwa carries out on the page itself, without a model call (instant, like Skydive
// starting before the request is finished). Pure: parses words into an intent; screen-agent.ts acts.
// English, Pidgin and a few Yoruba forms. Anything not recognised goes to the normal pipeline.
import { peekTopic, type PeekTopic } from "./peek-topic.ts";

export type ScreenCommand =
  | { kind: "scroll"; dir: "down" | "up" | "top" | "bottom" }
  | { kind: "back" }
  | { kind: "tap"; target: string; ordinal?: number }
  | { kind: "point"; target: string }
  | { kind: "type"; text: string; field?: string }
  | { kind: "peek"; topic: PeekTopic };

const ORD: Record<string, number> = { first: 1, "1st": 1, one: 1, second: 2, "2nd": 2, two: 2, third: 3, "3rd": 3, three: 3, fourth: 4, "4th": 4, four: 4, fifth: 5, "5th": 5, five: 5, last: -1 };

export function normalizeCommand(text: string): string {
  return text
    .toLowerCase()
    .replace(/[“”"'.!?,]/g, " ")
    .replace(/\b(hey|hi|ok|okay|um+|uh+|abeg|please|pls|now|o)\b/g, " ")
    .replace(/\b(muyiwa)\b/g, " ")
    .replace(/\b(can|could|would|will) you\b/g, " ")
    .replace(/\b(for me|for us)\b/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function parseScreenCommand(raw: string): ScreenCommand | null {
  const t = normalizeCommand(raw);
  if (!t || t.split(" ").length > 12) return null;
  // Scroll
  if (/^(scroll|go|move|take me|jump)( (back|all the way))? (to )?(the )?(top|beginning|start)( of (the )?(page|list))?$/.test(t)) return { kind: "scroll", dir: "top" };
  if (/^(scroll|go|move|take me|jump)( all the way)? (to )?(the )?(bottom|end)( of (the )?(page|list))?$/.test(t)) return { kind: "scroll", dir: "bottom" };
  if (/^(scroll( it| am)?|go|move|swipe)( a bit| small)? (down|downward|lower)( a bit| small)?$|^(scroll|show( me)? more|see more|next|load more|scroll am)$|^(sọ̀kalẹ̀|sokale)$/.test(t)) return { kind: "scroll", dir: "down" };
  if (/^(scroll( it| am)?|go|move|swipe)( a bit| small)? (up|upward|higher)( a bit| small)?$|^(scroll up|go up)$/.test(t)) return { kind: "scroll", dir: "up" };
  if (/^(go )?back$|^go back( to the previous page)?$|^previous page$/.test(t)) return { kind: "back" };
  // Point (guide mode): show where something is without pressing it
  let m = t.match(/^(where is|where s|where do i find|point (to|at)|highlight|show me where( is)?) (the )?(.+?)( button| tab| link)?$/);
  if (m) return { kind: "point", target: m[5] };
  // Type into a field
  m = t.match(/^(search|look up|find) (for )?(.+)$/);
  if (m) return { kind: "type", text: m[3], field: "search" };
  m = t.match(/^type (.+?)( in(to)? (the )?(.+))?$/);
  if (m) return { kind: "type", text: m[1], field: m[5] };
  // Pull data into the bubble ("open records", "show my stock", "pull up my debtors")
  m = t.match(/^(show me|let me see|open|show|pull up|bring up|display|see|check|view)( on)? (.+?)( page| tab)?$/);
  if (m && peekTopic(m[3])) return { kind: "peek", topic: peekTopic(m[3])! };
  // Tap / open an item
  m = t.match(/^(tap|click|press|select|open|choose|pick|hit|enter|go into)( on)? (the )?(first|second|third|fourth|fifth|last|1st|2nd|3rd|4th|5th)( one| item| row| record| sale| expense| repayment| customer| entry)?$/);
  if (m) return { kind: "tap", target: "", ordinal: ORD[m[4]] };
  m = t.match(/^(tap|click|press|select|open|choose|pick|hit|go to|go into|switch to)( on)? (the )?(.+?)( button| tab| link| page| one)?$/);
  if (m) return { kind: "tap", target: m[4] };
  return null;
}

/** Score how well a visible label matches the words the trader used (0 = no match). */
export function matchScore(label: string, target: string): number {
  const L = label.toLowerCase().replace(/[^a-z0-9₦\s]/g, " ").replace(/\s+/g, " ").trim();
  const T = target.toLowerCase().replace(/[^a-z0-9₦\s]/g, " ").replace(/\s+/g, " ").trim();
  if (!L || !T) return 0;
  if (L === T) return 100;
  if (L.startsWith(T)) return 80;
  if (L.includes(T)) return 65;
  const tw = T.split(" ").filter((w) => w.length > 1 && !["the", "my", "a", "an", "of", "s"].includes(w));
  if (!tw.length) return 0;
  const lw = new Set(L.split(" "));
  const hit = tw.filter((w) => lw.has(w) || [...lw].some((x) => x.startsWith(w) && w.length >= 3)).length;
  return hit === tw.length ? 50 + hit : hit > 0 ? 20 * (hit / tw.length) : 0;
}
