// Conversation controller rules (Prototype 1.3): what to do with something the trader
// says or types WHILE Muyiwa is busy, and the instruction queue. Pure, so it can be
// tested and reused by the voice and text paths alike.
//
//   "stop" / "wait" / "cancel"             → interrupt now (stop speech, abort the request,
//                                             cancel a running analysis). Nothing else is sent
//                                             unless more words follow ("stop, show my debts").
//   "actually…" / "change…" / "make it…"   → an urgent correction: runs NEXT, ahead of the queue
//                                             (after the current request, so there is a card to change).
//   anything else                          → queued in order (at most MAX_QUEUE).
//
// The server stays authoritative: corrections become new proposals that still need a yes,
// and an aborted request never saves anything (see engine.ts).

export type Interjection = { kind: "stop"; rest: string } | { kind: "correction" } | { kind: "normal" };

const STOP = /^(stop|wait|hold on|cancel( (that|it))?|forget (it|that)|never ?mind|leave (it|am)|no+|enough|shut up|be quiet|e don do|rara|duro)\b[\s,.!]*/i;
const CORRECTION = /^(actually|sorry|i mean|correction|no,|not that|change|make it|make am|it'?s|it is|instead|don'?t save|do not save)\b/i;

export function classifyInterjection(text: string): Interjection {
  const t = text.trim();
  const m = STOP.exec(t);
  if (m) {
    const rest = t.slice(m[0].length).trim();
    // "no, change it to five" is a correction, not just a stop.
    if (rest && CORRECTION.test(rest)) return { kind: "correction" };
    if (/^no\b/i.test(t) && rest) return { kind: "correction" };
    return { kind: "stop", rest };
  }
  return CORRECTION.test(t) ? { kind: "correction" } : { kind: "normal" };
}

export const MAX_QUEUE = 5;
export type QueuedInstruction = { id: string; text: string; urgent: boolean; at: number };

/** Adds an instruction: urgent ones go ahead of normal ones (in their own arrival order). Duplicates are ignored. */
export function enqueue(q: QueuedInstruction[], item: QueuedInstruction): QueuedInstruction[] | null {
  if (q.some((x) => x.text.trim().toLowerCase() === item.text.trim().toLowerCase())) return q;
  if (q.length >= MAX_QUEUE) return null;
  if (!item.urgent) return [...q, item];
  const lastUrgent = q.reduce((i, x, idx) => (x.urgent ? idx : i), -1);
  return [...q.slice(0, lastUrgent + 1), item, ...q.slice(lastUrgent + 1)];
}

export function dequeue(q: QueuedInstruction[]): [QueuedInstruction | null, QueuedInstruction[]] {
  return q.length ? [q[0], q.slice(1)] : [null, q];
}

export function removeQueued(q: QueuedInstruction[], id: string): QueuedInstruction[] {
  return q.filter((x) => x.id !== id);
}
