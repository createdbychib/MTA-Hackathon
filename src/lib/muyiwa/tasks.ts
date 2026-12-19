// Client-side view of Muyiwa's task progress (migration 9).
// The server sends stage CODES; this file owns the fixed wording. Nothing here
// invents progress: a step is shown only if the backend reported it.

export type TaskEvent = { seq: number; stage: string; detail?: string | null; lang?: string | null; at?: string };
export type TaskState = {
  client_turn_id: string;
  conversation_id: string;
  kind: "voice" | "text" | "decision";
  status: "processing" | "completed" | "failed";
  stage: string;
  seq: number;
  events: TaskEvent[];
  updated_at: string;
};
type Lang = "en" | "pcm" | "yo";

export const FINAL_STAGES = new Set(["completed", "failed", "cancelled", "awaiting_confirmation"]);
/** Details that report the RESULT of a step (already finished), not its start. */
const RESULT_DETAILS = new Set(["matched", "ambiguous", "not_found"]);
const isFinished = (e: Pick<TaskEvent, "stage" | "detail">) => FINAL_STAGES.has(e.stage) || RESULT_DETAILS.has(e.detail ?? "");

/** Accept a broadcast/DB row only if it is newer than what we have (duplicate or late delivery is ignored). */
export function mergeTask(tasks: Record<string, TaskState>, incoming: unknown): Record<string, TaskState> {
  const t = parseTask(incoming);
  if (!t) return tasks;
  const have = tasks[t.client_turn_id];
  if (have && have.seq >= t.seq) return tasks;
  const next = { ...tasks, [t.client_turn_id]: t };
  // Keep memory bounded: the 20 most recent tasks.
  const keys = Object.keys(next);
  if (keys.length > 20) {
    keys.sort((a, b) => next[a].updated_at.localeCompare(next[b].updated_at));
    for (const k of keys.slice(0, keys.length - 20)) delete next[k];
  }
  return next;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export function parseTask(v: unknown): TaskState | null {
  if (typeof v !== "object" || v === null) return null;
  const o = v as Record<string, unknown>;
  if (typeof o.client_turn_id !== "string" || !UUID.test(o.client_turn_id)) return null;
  if (typeof o.seq !== "number" || typeof o.stage !== "string" || !Array.isArray(o.events)) return null;
  const events = (o.events as unknown[])
    .filter((e): e is TaskEvent => typeof e === "object" && e !== null && typeof (e as TaskEvent).seq === "number" && typeof (e as TaskEvent).stage === "string")
    .sort((a, b) => a.seq - b.seq);
  return {
    client_turn_id: o.client_turn_id.toLowerCase(),
    conversation_id: String(o.conversation_id ?? ""),
    kind: o.kind === "voice" || o.kind === "decision" ? o.kind : "text",
    status: o.status === "completed" || o.status === "failed" ? o.status : "processing",
    stage: o.stage,
    seq: o.seq,
    events,
    updated_at: String(o.updated_at ?? ""),
  };
}

// ── Wording ──────────────────────────────────────────────────────────────
// Key: "stage:detail" or "stage". Pidgin and Yoruba need native-speaker review.
const L: Record<string, Record<Lang, string>> = {
  received: { en: "Got your request", pcm: "I don collect your request", yo: "Mo ti gba ibeere yin" },
  "received:voice": { en: "Got your recording", pcm: "I don collect your voice note", yo: "Mo ti gba ohun yin" },
  "received:retry": { en: "Trying again", pcm: "I dey try am again", yo: "Mo n tun gbiyanju" },
  interpreting: { en: "Understanding your request", pcm: "I dey understand wetin you talk", yo: "Mo n gbo ohun ti e so" },
  "interpreting:voice": { en: "Listening to your recording", pcm: "I dey listen to wetin you talk", yo: "Mo n tẹtisi ohun yin" },
  "interpreting:language": { en: "Listening and identifying the language", pcm: "I dey listen, I dey check which language", yo: "Mo n tẹtisi, mo n wo ede ti e lo" },
  "interpreting:select_provider": { en: "Choosing the best speech engine for your language", pcm: "I dey choose the best engine for your language", yo: "Mo n yan ẹrọ ohun to dara ju fun ede yin" },
  "interpreting:specialist": { en: "Transcribing with a Nigerian-language speech model", pcm: "I dey write wetin you talk with Naija speech model", yo: "Mo n ko ohun yin sile pelu ẹrọ ede Naijiria" },
  "interpreting:transcript": { en: "Understanding your request", pcm: "I dey understand wetin you talk", yo: "Mo n gbo ohun ti e so" },
  "resolving_entities:names": { en: "Checking customer names", pcm: "I dey check customer names", yo: "Mo n sayẹwo oruko onibara" },
  understood: { en: "Understood", pcm: "I don understand", yo: "O ye mi" },
  resolving_entities: { en: "Checking your customers", pcm: "I dey check your customers", yo: "Mo n wo awon onibara yin" },
  "resolving_entities:customer": { en: "Finding the customer in your records", pcm: "I dey find the customer for your records", yo: "Mo n wa onibara naa ninu akosile yin" },
  "resolving_entities:matched": { en: "Customer found", pcm: "I don see the customer", yo: "Mo ti ri onibara naa" },
  "resolving_entities:ambiguous": { en: "More than one customer matches", pcm: "Pass one customer match", yo: "Onibara ju okan lo lo baamu" },
  "resolving_entities:not_found": { en: "Customer not in your records", pcm: "Customer no dey your records", yo: "Onibara naa ko si ninu akosile" },
  retrieving_data: { en: "Checking your records", pcm: "I dey check your records", yo: "Mo n wo akosile yin" },
  "retrieving_data:summary": { en: "Checking your sales and expenses", pcm: "I dey check your sales and expenses", yo: "Mo n wo oja tita ati inawo yin" },
  "retrieving_data:sales": { en: "Checking your sales records", pcm: "I dey check your sales", yo: "Mo n wo akosile oja tita" },
  "retrieving_data:expenses": { en: "Checking your expenses", pcm: "I dey check your expenses", yo: "Mo n wo inawo yin" },
  "retrieving_data:repayments": { en: "Checking repayments", pcm: "I dey check money wey dem pay back", yo: "Mo n wo sisan gbese" },
  "retrieving_data:balance": { en: "Checking what the customer owes", pcm: "I dey check wetin the customer owe", yo: "Mo n wo gbese onibara naa" },
  "retrieving_data:debts": { en: "Checking who owes you", pcm: "I dey check who dey owe you", yo: "Mo n wo awon ti o je yin" },
  "retrieving_data:customers": { en: "Searching your customers", pcm: "I dey search your customers", yo: "Mo n wa awon onibara yin" },
  "retrieving_data:open_sales": { en: "Finding the customer's unpaid sales", pcm: "I dey find the sales wey dem never pay finish", yo: "Mo n wa oja ti won ko tii san tan" },
  "retrieving_data:customer_history": { en: "Checking the customer's history", pcm: "I dey check the customer history", yo: "Mo n wo itan onibara naa" },
  "retrieving_data:a_plan": { en: "Planning the analysis", pcm: "I dey plan the analysis", yo: "Mo n seto ayewo naa" },
  "retrieving_data:a_overview": { en: "Adding up your sales and expenses", pcm: "I dey add your sales and expenses", yo: "Mo n se aropo oja tita ati inawo yin" },
  "retrieving_data:a_overview_compare": { en: "Adding up the period to compare with", pcm: "I dey add the period wey we go compare", yo: "Mo n se aropo akoko ti a fi we" },
  "retrieving_data:a_customers": { en: "Checking what each customer owes and when they last bought", pcm: "I dey check wetin each customer owe and when dem last buy", yo: "Mo n wo gbese onibara kookan ati igba ti won ra kehin" },
  "retrieving_data:a_inventory": { en: "Checking your stock", pcm: "I dey check your stock", yo: "Mo n wo ere yin" },
  "retrieving_data:a_products": { en: "Checking what you sold", pcm: "I dey check wetin you sell", yo: "Mo n wo ohun ti e ta" },
  "retrieving_data:a_series": { en: "Looking at your sales week by week", pcm: "I dey look your sales week by week", yo: "Mo n wo oja tita yin losoose" },
  "retrieving_data:live_search": { en: "Looking this up online", pcm: "I dey look am up online", yo: "Mo n wa a lori ayelujara" },
  "preparing_action:explain": { en: "Putting the answer together", pcm: "I dey put the answer together", yo: "Mo n ko idahun jo" },
  "completed:analysis": { en: "Analysis done", pcm: "Analysis don finish", yo: "Ayewo ti pari" },
  "completed:task_paused": { en: "Paused", pcm: "E don pause", yo: "A ti da duro" },
  preparing_action: { en: "Preparing it", pcm: "I dey prepare am", yo: "Mo n pese re" },
  "preparing_action:sale": { en: "Preparing the sale", pcm: "I dey prepare the sale", yo: "Mo n pese oja tita naa" },
  "preparing_action:expense": { en: "Preparing the expense", pcm: "I dey prepare the expense", yo: "Mo n pese inawo naa" },
  "preparing_action:repayment": { en: "Preparing the repayment", pcm: "I dey prepare the payment", yo: "Mo n pese sisan naa" },
  "preparing_action:customer": { en: "Preparing the new customer", pcm: "I dey prepare the new customer", yo: "Mo n pese onibara tuntun" },
  awaiting_confirmation: { en: "Ready — waiting for your confirmation", pcm: "E don ready — I dey wait make you confirm", yo: "O ti setan — mo n duro de ijerisi yin" },
  executing_action: { en: "Saving", pcm: "I dey save am", yo: "Mo n fi pamo" },
  "executing_action:sale": { en: "Saving your sale", pcm: "I dey save your sale", yo: "Mo n fi oja tita yin pamo" },
  "executing_action:expense": { en: "Saving your expense", pcm: "I dey save your expense", yo: "Mo n fi inawo yin pamo" },
  "executing_action:repayment": { en: "Saving the repayment", pcm: "I dey save the payment", yo: "Mo n fi sisan naa pamo" },
  "executing_action:customer": { en: "Adding the customer", pcm: "I dey add the customer", yo: "Mo n fi onibara naa kun" },
  "executing_action:cancel": { en: "Cancelling", pcm: "I dey cancel am", yo: "Mo n fagile" },
  completed: { en: "Done", pcm: "E don finish", yo: "O ti pari" },
  "completed:saved": { en: "Saved", pcm: "E don save", yo: "O ti wa ni ipamo" },
  "completed:navigated": { en: "Opened", pcm: "I don open am", yo: "Mo ti si i" },
  "completed:inactive": { en: "That card is no longer active", pcm: "That card no dey active again", yo: "Kaadi yen ko sise mo" },
  failed: { en: "Not completed — nothing was saved", pcm: "E no work — nothing save", yo: "Ko pari — ko si nkan ti a fipamo" },
  "failed:not_saved": { en: "Not saved", pcm: "E no save", yo: "A ko fi pamo" },
  "failed:expired": { en: "Card expired — not saved", pcm: "Card don expire — e no save", yo: "Kaadi ti pari — a ko fi pamo" },
  "failed:timeout": { en: "Took too long — nothing was saved", pcm: "E take too long — nothing save", yo: "O pe ju — ko si nkan ti a fipamo" },
  "failed:rate_limited": { en: "Too many requests — nothing was saved", pcm: "Request too plenty — nothing save", yo: "Ibeere po ju — ko si nkan ti a fipamo" },
  "failed:no_speech": { en: "No speech heard", pcm: "I no hear anything", yo: "Mi o gbo nkankan" },
  "failed:unclear": { en: "Couldn't hear clearly", pcm: "I no hear am well", yo: "Mi o gbo o daadaa" },
  cancelled: { en: "Cancelled — nothing was saved", pcm: "I don cancel am — nothing save", yo: "Mo ti fagile — ko si nkan ti a fipamo" },
};

export function stageLabel(e: Pick<TaskEvent, "stage" | "detail">, lang: Lang, kind?: TaskState["kind"]): string {
  const d = e.detail ?? (kind === "voice" && (e.stage === "received" || e.stage === "interpreting") ? "voice" : null);
  const entry = (d && L[`${e.stage}:${d}`]) || L[e.stage];
  return entry ? entry[lang] ?? entry.en : e.stage;
}

export function taskLang(t: TaskState, fallback: Lang = "en"): Lang {
  for (let i = t.events.length - 1; i >= 0; i--) {
    const l = t.events[i].lang;
    if (l === "en" || l === "pcm" || l === "yo") return l;
  }
  return fallback;
}

export type TaskStep = { key: string; label: string; state: "done" | "current" | "failed" };

/**
 * One line per reported step. Consecutive events of the same stage collapse into
 * one line showing the latest (e.g. "Finding the customer" → "Customer found").
 */
export function taskSteps(t: TaskState, lang: Lang): TaskStep[] {
  const steps: TaskStep[] = [];
  for (const e of t.events) {
    if (e.stage === "understood") continue; // shown implicitly by what follows
    const label = stageLabel(e, lang, t.kind);
    const prev = steps[steps.length - 1];
    if (prev && prev.key.split("#")[0] === e.stage && e.stage !== "interpreting") {
      prev.label = label;
      prev.key = `${e.stage}#${e.seq}`;
      continue;
    }
    steps.push({ key: `${e.stage}#${e.seq}`, label, state: "done" });
  }
  const last = steps[steps.length - 1];
  if (last) {
    const finalStage = t.events[t.events.length - 1]?.stage ?? t.stage;
    if (finalStage === "failed") last.state = "failed";
    else if (t.status === "processing" && !isFinished(t.events[t.events.length - 1] ?? { stage: t.stage })) last.state = "current";
  }
  return steps;
}

/** The single updating headline for an active task. */
export function taskHeadline(t: TaskState, lang: Lang): string {
  const e = t.events[t.events.length - 1];
  const label = e ? stageLabel(e, lang, t.kind) : stageLabel({ stage: t.stage }, lang, t.kind);
  return t.status === "processing" && !isFinished(e ?? { stage: t.stage }) ? `${label}…` : label;
}
