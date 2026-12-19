// Runs one analysis task: records it durably (agent_tasks), executes its read-only steps through allow-listed
// database functions, checkpoints between steps (honouring pause / cancel), builds grounded facts, words them
// (deterministically, or with the model under a numeric guard), and finishes the task.
//
// Three layers stay separate: the model only chose the `kind` (intelligence); this file and the database
// establish what actually happened (execution); the app shows task state and results (experience).
// A task never writes financial records.
import { groundNarrative } from "../analytics/grounding.ts";
import type { ProgressSink } from "../progress.ts";
import type { AssistantData, Card, FinalStage, IntentProvider, Lang, MuyiwaStore } from "../types.ts";
import type { AnalysisSpec } from "./analysis.ts";
import { buildFacts, type Facts, type StepResults } from "./facts.ts";
import { definitionFor, VIEW_FOR } from "./report.ts";
import { planSteps } from "./steps.ts";
import { agentText, renderAnalysis } from "./text.ts";

export type AgentOutcome = { text: string; data: AssistantData; final?: FinalStage };
export type AgentContext = {
  store: MuyiwaStore;
  provider?: IntentProvider | null;
  progress: ProgressSink;
  today: string;
  conversationId: string;
  lang: Lang;
  /** The trader's own words (stored with the task, and given to the model as quoted data). */
  request: string;
  /** Idempotency key for the task: a retry of the same turn reuses the same task. */
  taskKey: string;
  now?: () => number;
  /** Aborted when the trader interrupts the request: the task is PAUSED at the next step (not cancelled), so a correction can redirect it. */
  signal?: AbortSignal;
};

export type AgentMetrics = {
  kind: string; steps: number; tool_ms: number; total_ms: number;
  narration: "none" | "model" | "fallback_ungrounded" | "fallback_error" | "skipped";
  model_ms?: number; tokens_in?: number; tokens_out?: number; failure?: string;
};

/** The kinds where wording the facts adds something. The rest are fully answered by the deterministic text. */
export const NARRATE_KINDS: ReadonlySet<AnalysisSpec["kind"]> = new Set(["expense_change", "business_impact", "restock_advice"]);
const MAX_PERSIST_CHARS = 20_000;
const MAX_NARRATION_CHARS = 600;

type TaskRow = {
  id: string; status: string; steps_done: { id: string }[]; results: Record<string, unknown>; error?: unknown;
  /** Fencing token (migration 15): issued by start / claim, required on every checkpoint and finish. */
  worker_id?: string | null;
  /** The instruction version this worker runs under; a newer version means "stop, the instructions changed". */
  instruction_version?: number;
};
/** What a checkpoint says. `reason` tells a stop caused by a pause / cancel request from one caused by losing the task. */
type CheckpointResult = { stop: boolean; status: string; reason?: "final" | "stale_worker" | "superseded" | "control" };
/** What a finish says: applied only when the task reached the status asked for. */
type FinishResult = { applied: boolean; status: string; reason?: "final" | "stale_worker" | "superseded" | "cancel_requested"; task?: { results?: Record<string, unknown> } };

/** Facts as the model sees them: naira instead of kobo, so it never converts. The guard checks against this same object. */
export function toModelFacts(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(toModelFacts);
  if (v && typeof v === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, x] of Object.entries(v)) {
      if (k.endsWith("_kobo") && typeof x === "number") out[k.replace(/_kobo$/, "_naira")] = x / 100;
      else out[k] = toModelFacts(x);
    }
    return out;
  }
  return v;
}

const info = (lang: Lang, text: string, final?: FinalStage): AgentOutcome => ({ text, data: { type: "info", language: lang, draft: null }, final });

export async function runAnalysis(ctx: AgentContext, spec: AnalysisSpec): Promise<AgentOutcome> {
  const now = ctx.now ?? Date.now;
  const t0 = now();
  const { store, lang } = ctx;
  const { range, compare, steps } = planSteps(spec, store.businessId, ctx.today);
  const m: AgentMetrics = { kind: spec.kind, steps: steps.length, tool_ms: 0, total_ms: 0, narration: "none" };

  ctx.progress.emit("retrieving_data", "a_plan", lang);
  const started = await store.rpc<{ replayed: boolean; task: TaskRow }>("agent_task_start", {
    p_business_id: store.businessId, p_client_task_id: ctx.taskKey, p_conversation_id: ctx.conversationId,
    p_request: ctx.request, p_kind: spec.kind,
    p_params: { period: spec.period, compare: spec.compare, horizon: spec.horizon, product: spec.product, topic: spec.topic },
    p_plan: steps.map((s) => ({ id: s.id, tool: s.rpc })), p_queue: false, p_queue_after: null,
  });
  if (started.error || !started.data) {
    if (started.error?.hint === "too_many_tasks") return info(lang, agentText("too_many", lang));
    return info(lang, agentText("failed", lang), { stage: "failed", detail: "task_start" });
  }
  let task = started.data.task;

  if (started.data.replayed) {
    // A retry of the same request: a finished task is replayed, never run twice.
    const saved = task.results.outcome as { text: string; data: AssistantData } | undefined;
    if (task.status === "completed" && saved) return { text: saved.text, data: saved.data, final: { stage: "completed" } };
    if (task.status === "cancelled") return info(lang, agentText("cancelled", lang), { stage: "cancelled" });
    if (task.status === "failed") return info(lang, agentText("failed", lang), { stage: "failed", detail: "task_failed" });
    const claimed = await store.rpc<TaskRow | null>("agent_task_claim", { p_task_id: task.id });
    if (claimed.error || !claimed.data) return info(lang, agentText(task.status === "paused" ? "paused" : "busy", lang), { stage: "completed" });
    // A cancel or pause that was pending while the previous worker died is honoured by the claim, not discarded.
    if (claimed.data.status === "cancelled") return info(lang, agentText("cancelled", lang), { stage: "cancelled" });
    if (claimed.data.status === "paused") return info(lang, agentText("paused", lang), { stage: "completed", detail: "task_paused" });
    task = { ...task, ...claimed.data };
  }
  const worker = task.worker_id ?? null;
  const version = task.instruction_version ?? 1;
  // No token means this call does not hold the task (it was not started or claimed by us): do nothing to it.
  if (!worker) return info(lang, agentText("busy", lang), { stage: "completed" });
  const busy = (): AgentOutcome => info(lang, agentText("busy", lang), { stage: "completed" });

  const done = new Set(task.steps_done.map((s) => s.id));
  const results: StepResults = {};
  const finish = (status: "completed" | "failed", results: Record<string, unknown> | null, error: Record<string, unknown> | null) =>
    store.rpc<FinishResult>("agent_task_finish", {
      p_task_id: task.id, p_status: status, p_results: results, p_error: error, p_metrics: m, p_worker_id: worker, p_instruction_version: version,
    });
  /** The outcome to give when the database refused to complete the task as we asked. */
  const refused = (f: FinishResult | null): AgentOutcome => {
    if (f?.status === "cancelled") return info(lang, agentText("cancelled", lang), { stage: "cancelled" });
    if (f?.reason === "final" && f.status === "completed") {
      // Another worker completed it first: give the same saved answer rather than a second, possibly different one.
      const saved = f.task?.results?.outcome as { text: string; data: AssistantData } | undefined;
      if (saved) return { text: saved.text, data: saved.data, final: { stage: "completed" } };
    }
    if (f?.reason === "final" && f.status === "failed") return info(lang, agentText("failed", lang), { stage: "failed", detail: "task_failed" });
    if (f?.reason === "superseded") return info(lang, agentText("superseded", lang), { stage: "cancelled", detail: "superseded" });
    return busy(); // stale_worker: someone else holds the task now; this worker writes nothing more
  };
  const fail = async (code: string): Promise<AgentOutcome> => {
    m.failure = code; m.total_ms = now() - t0;
    const f = await finish("failed", null, { code });
    if (f.data && !f.data.applied) return refused(f.data);
    return info(lang, agentText("failed", lang), { stage: "failed", detail: code.slice(0, 32).replace(/[^a-z_]/g, "_") });
  };
  const stopped = async (r: CheckpointResult): Promise<AgentOutcome> => {
    // Superseded = the trader changed the instruction (redirect); the newer request carries the answer.
    if (r.reason === "superseded") return info(lang, agentText("superseded", lang), { stage: "cancelled", detail: "superseded" });
    if (r.reason === "stale_worker") return busy();
    if (r.reason === "final") {
      // The task ended while this worker was still going (another worker finished it, or it was cancelled).
      // Finishing an already-finished task changes nothing and hands back its saved outcome.
      if (r.status === "completed") return refused((await finish("completed", null, null)).data ?? null);
      return r.status === "cancelled" ? info(lang, agentText("cancelled", lang), { stage: "cancelled" }) : info(lang, agentText("failed", lang), { stage: "failed", detail: "task_failed" });
    }
    return r.status === "cancelled" ? info(lang, agentText("cancelled", lang), { stage: "cancelled" }) : info(lang, agentText("paused", lang), { stage: "completed", detail: "task_paused" });
  };

  for (const step of steps) {
    // Reuse a finished step after an interruption instead of asking the database again.
    const saved = done.has(step.id) ? (task.results[step.id] as StepResults[keyof StepResults] | null | undefined) : undefined;
    if (saved) { (results as Record<string, unknown>)[step.id] = saved; continue; }

    if (ctx.signal?.aborted) {
      // The trader interrupted (usually to correct the request). Park the task: a pause request followed
      // by this worker's own checkpoint makes it "paused" now, keeping finished steps for a redirect or Resume.
      await store.rpc("agent_task_control", { p_task_id: task.id, p_action: "pause" });
      const parked = await store.rpc<CheckpointResult>("agent_task_checkpoint", {
        p_task_id: task.id, p_status: "retrieving", p_current_step: step.id, p_done: null, p_result_key: null, p_result: null, p_code: "interrupted",
        p_worker_id: worker, p_instruction_version: version,
      });
      if (parked.data?.stop) return await stopped(parked.data);
      return info(lang, agentText("paused", lang), { stage: "completed", detail: "task_paused" });
    }
    ctx.progress.emit("retrieving_data", `a_${step.id}`, lang);
    const before = await store.rpc<CheckpointResult>("agent_task_checkpoint", {
      p_task_id: task.id, p_status: "retrieving", p_current_step: step.id, p_done: null, p_result_key: null, p_result: null, p_code: "step_started",
      p_worker_id: worker, p_instruction_version: version,
    });
    if (before.error) return fail("checkpoint");
    if (before.data?.stop) return await stopped(before.data);

    const s0 = now();
    const res = await store.rpc<unknown>(step.rpc, step.args);
    const ms = now() - s0;
    m.tool_ms += ms;
    if (res.error || res.data === null || res.data === undefined) return fail(`tool_${step.id}`.slice(0, 40));
    (results as Record<string, unknown>)[step.id] = res.data;

    const text = JSON.stringify(res.data);
    const persist = text.length <= MAX_PERSIST_CHARS;
    const after = await store.rpc<CheckpointResult>("agent_task_checkpoint", {
      p_task_id: task.id, p_status: "retrieving", p_current_step: step.id, p_done: { id: step.id, ok: true, ms },
      p_result_key: persist ? step.id : null, p_result: persist ? res.data : null, p_code: "step_done",
      p_worker_id: worker, p_instruction_version: version,
    });
    if (after.error) return fail("checkpoint");
    if (after.data?.stop) return await stopped(after.data);
  }

  let facts: Facts;
  try {
    facts = buildFacts(spec, range, compare, results, ctx.today);
  } catch {
    return fail("facts");
  }

  ctx.progress.emit("preparing_action", "explain", lang);
  const rendered = renderAnalysis(lang, facts, spec.period, spec.product);
  let text = rendered.text;
  let assisted = false;

  if (NARRATE_KINDS.has(spec.kind) && ctx.provider?.narrate) {
    const modelFacts = toModelFacts(facts);
    const n0 = now();
    const out = await ctx.provider.narrate({ language: lang, question: ctx.request, kind: spec.kind, facts: modelFacts });
    m.model_ms = now() - n0;
    if (out.ok) {
      m.tokens_in = out.usage?.inputTokens; m.tokens_out = out.usage?.outputTokens;
      const candidate = out.text.trim();
      const g = groundNarrative(candidate, modelFacts);
      if (candidate && candidate.length <= MAX_NARRATION_CHARS && g.ok) { text = candidate; assisted = true; m.narration = "model"; }
      else m.narration = "fallback_ungrounded"; // a figure the database did not produce: the model's words are discarded
    } else m.narration = "fallback_error";
  } else if (NARRATE_KINDS.has(spec.kind)) m.narration = "skipped";

  const card: Card = {
    type: "analysis", kind: spec.kind, task_id: task.id, period: range, compare, view: VIEW_FOR[spec.kind], notes: facts.notes,
    wording: assisted ? "assisted" : "records", general_reasoning: assisted && spec.kind === "business_impact", definition: definitionFor(spec),
  };
  const data: AssistantData = { type: "answer", language: lang, card, draft: null, speech: assisted ? text : rendered.speech };
  m.total_ms = now() - t0;
  const fin = await finish("completed", { outcome: { text, data }, facts }, null);
  if (fin.error || !fin.data) return fail("finish");
  // The database decides whether the task really completed: a cancel request, a newer worker or a changed
  // instruction means this answer must not be presented as the task's result.
  if (!fin.data.applied) return refused(fin.data);
  return { text, data, final: { stage: "completed", detail: "analysis" } };
}
