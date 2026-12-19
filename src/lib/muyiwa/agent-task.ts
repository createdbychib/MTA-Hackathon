// Client view of an agent task (migration 13). Everything shown comes from the task row the database
// keeps: the plan, the steps it has finished, the step it is on, and its status. Nothing is inferred.

export type AgentTaskStatus =
  | "received" | "understanding" | "planning" | "retrieving" | "executing" | "awaiting_confirmation"
  | "paused" | "queued" | "completed" | "failed" | "cancelled";
type Lang = "en" | "pcm" | "yo";

export type AgentTaskView = {
  id: string;
  kind: string;
  status: AgentTaskStatus;
  control: "none" | "pause" | "cancel";
  currentStep: string | null;
  plan: { id: string }[];
  stepsDone: string[];
  seq: number;
  conversationId: string | null;
  updatedAt: string;
};

const STATUSES: readonly string[] = ["received", "understanding", "planning", "retrieving", "executing", "awaiting_confirmation", "paused", "queued", "completed", "failed", "cancelled"];
export const isFinalStatus = (s: AgentTaskStatus) => s === "completed" || s === "failed" || s === "cancelled";
/** Shown in the task panel: still running, waiting, or paused (a finished task is just a message). */
export const isOpenStatus = (s: AgentTaskStatus) => !isFinalStatus(s);

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ids = (v: unknown): { id: string }[] =>
  Array.isArray(v) ? v.filter((x): x is { id: string } => typeof x === "object" && x !== null && typeof (x as { id?: unknown }).id === "string").map((x) => ({ id: x.id })) : [];

/** Accepts a Realtime broadcast payload or a table row. Anything malformed is ignored. */
export function parseAgentTask(v: unknown): AgentTaskView | null {
  if (typeof v !== "object" || v === null) return null;
  const o = v as Record<string, unknown>;
  const id = String(o.task_id ?? o.id ?? "");
  if (!UUID.test(id) || typeof o.seq !== "number" || typeof o.status !== "string" || !STATUSES.includes(o.status)) return null;
  return {
    id: id.toLowerCase(),
    kind: String(o.kind ?? ""),
    status: o.status as AgentTaskStatus,
    control: o.control === "pause" || o.control === "cancel" ? o.control : "none",
    currentStep: typeof o.current_step === "string" ? o.current_step : null,
    plan: ids(o.plan),
    stepsDone: ids(o.steps_done).map((s) => s.id),
    seq: o.seq,
    conversationId: typeof o.conversation_id === "string" ? o.conversation_id : null,
    updatedAt: String(o.updated_at ?? ""),
  };
}

/** Older or repeated deliveries (by seq) never replace newer state. */
export function mergeAgentTask(have: AgentTaskView | null, incoming: AgentTaskView | null): AgentTaskView | null {
  if (!incoming) return have;
  if (!have || have.id !== incoming.id) {
    // A different task: prefer the one still open, then the newer one.
    if (!have) return incoming;
    if (isOpenStatus(have.status) !== isOpenStatus(incoming.status)) return isOpenStatus(incoming.status) ? incoming : have;
    return incoming.updatedAt >= have.updatedAt ? incoming : have;
  }
  return incoming.seq > have.seq ? incoming : have;
}

const GENERIC_STEP: Record<Lang, string> = { en: "Working on a step", pcm: "I dey work on one step", yo: "Mo ń ṣiṣẹ́ lórí ìgbésẹ̀ kan" };

/**
 * The database gives a running task a 60-second lease that every finished step renews. A task that still looks
 * active but has not changed for longer than that (plus a little grace) is no longer being worked on: the page that
 * started it was closed, or the server run was cut short. The UI says so and offers Resume instead of spinning forever.
 */
export const STALL_MS = 90_000;
const RUNNING: readonly AgentTaskStatus[] = ["received", "understanding", "planning", "retrieving", "executing"];
export function isInterrupted(t: AgentTaskView, now: number): boolean {
  if (!RUNNING.includes(t.status)) return false;
  const at = Date.parse(t.updatedAt);
  return Number.isFinite(at) && now - at > STALL_MS;
}

export type TaskLine = { id: string; label: string; state: "done" | "current" | "waiting" };

/** One line per planned step, in plan order: done (the database recorded it), current, or waiting. */
export function taskLines(t: AgentTaskView, lang: Lang): TaskLine[] {
  const done = new Set(t.stepsDone);
  return t.plan.map((p) => ({
    id: p.id,
    label: STEP_LABEL[p.id]?.[lang] ?? STEP_LABEL[p.id]?.en ?? GENERIC_STEP[lang],
    state: done.has(p.id) ? "done" : t.currentStep === p.id && t.status !== "paused" ? "current" : "waiting",
  }));
}

export function taskTitle(kind: string, lang: Lang): string {
  return KIND_LABEL[kind]?.[lang] ?? KIND_LABEL[kind]?.en ?? "Analysing your records";
}

export function statusText(t: AgentTaskView, lang: Lang, interrupted = false): string {
  if (interrupted) return { en: "This stopped before it finished. Your records are unchanged. Resume to continue.", pcm: "E stop before e finish. Your records no change. Press Continue make e continue.", yo: "Ó dúró kó tó parí. Àkọsílẹ̀ rẹ kò yípadà. Tẹ Tẹ̀síwájú láti tẹ̀ síwájú." }[lang];
  if (t.control === "pause") return { en: "Pausing at the next step…", pcm: "I go pause for the next step…", yo: "Yóò dúró ní ìgbésẹ̀ tó ń bọ̀…" }[lang];
  if (t.control === "cancel") return { en: "Stopping at the next step…", pcm: "I go stop for the next step…", yo: "Yóò dáwọ́ dúró ní ìgbésẹ̀ tó ń bọ̀…" }[lang];
  switch (t.status) {
    case "paused": return { en: "Paused. Your records are unchanged.", pcm: "E don pause. Your records no change.", yo: "A ti dá a dúró. Àkọsílẹ̀ rẹ kò yípadà." }[lang];
    case "queued": return { en: "Waiting its turn", pcm: "E dey wait im turn", yo: "Ó ń dúró dè àkókò rẹ̀" }[lang];
    case "awaiting_confirmation": return { en: "Waiting for your confirmation", pcm: "E dey wait make you confirm", yo: "Ó ń dúró de ìmúdájú rẹ" }[lang];
    case "planning": case "received": case "understanding": return { en: "Planning the analysis", pcm: "I dey plan the analysis", yo: "Mo ń ṣètò àyẹ̀wò náà" }[lang];
    default: return { en: "Working on it", pcm: "I dey work on am", yo: "Mo ń ṣiṣẹ́ lé e lórí" }[lang];
  }
}

const STEP_LABEL: Record<string, Record<Lang, string>> = {
  overview: { en: "Adding up your sales and expenses", pcm: "I dey add your sales and expenses", yo: "Mo ń ṣe àròpọ̀ títà àti ìnáwó rẹ" },
  overview_compare: { en: "Adding up the period to compare with", pcm: "I dey add the period wey we go compare", yo: "Mo ń ṣe àròpọ̀ àkókò tí a fi wé" },
  customers: { en: "Checking each customer: what they owe and when they last bought", pcm: "I dey check each customer: wetin dem owe and when dem last buy", yo: "Mo ń wo oníbàárà kọ̀ọ̀kan: gbèsè àti ìgbà tó kẹ́yìn ra nǹkan" },
  inventory: { en: "Checking your stock", pcm: "I dey check your stock", yo: "Mo ń wo ẹrù rẹ" },
  products: { en: "Checking what you sold", pcm: "I dey check wetin you sell", yo: "Mo ń wo ohun tí o tà" },
  series: { en: "Looking at your sales week by week", pcm: "I dey look your sales week by week", yo: "Mo ń wo títà rẹ ní ọ̀sẹ̀ kọ̀ọ̀kan" },
};

const KIND_LABEL: Record<string, Record<Lang, string>> = {
  period_summary: { en: "Summarising your business", pcm: "I dey summarise your business", yo: "Mo ń ṣe àkópọ̀ iṣẹ́ rẹ" },
  period_compare: { en: "Comparing two periods", pcm: "I dey compare two periods", yo: "Mo ń fi àkókò méjì wé ara wọn" },
  top_debtors: { en: "Finding who owes you most", pcm: "I dey find who dey owe you pass", yo: "Mo ń wá ẹni tó jẹ ọ́ jù" },
  restock_list: { en: "Checking what to restock", pcm: "I dey check wetin to restock", yo: "Mo ń wo ohun tí ó yẹ kí o tún rà" },
  expense_change: { en: "Looking at why your expenses changed", pcm: "I dey look why your expenses change", yo: "Mo ń wo ìdí tí ìnáwó rẹ fi yípadà" },
  inactive_customers: { en: "Finding customers who stopped buying", pcm: "I dey find customers wey don stop to buy", yo: "Mo ń wá àwọn oníbàárà tí wọ́n ti dáwọ́ ríra dúró" },
  forecast: { en: "Forecasting your sales", pcm: "I dey forecast your sales", yo: "Mo ń sọ títà rẹ tẹ́lẹ̀" },
  business_impact: { en: "Checking what this means for your shop", pcm: "I dey check wetin this mean for your shop", yo: "Mo ń wo ohun tí èyí túmọ̀ sí fún ṣọ́ọ̀bù rẹ" },
  day_review: { en: "Reviewing your day, your debts and your stock", pcm: "I dey review your day, your debt and your stock", yo: "Mo ń ṣe àyẹ̀wò ọjọ́ rẹ, gbèsè àti ẹrù rẹ" },
  restock_advice: { en: "Checking whether to restock", pcm: "I dey check if you suppose restock", yo: "Mo ń wo bóyá ó yẹ kí o tún rà" },
};
