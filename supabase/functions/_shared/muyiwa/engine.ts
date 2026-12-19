// Request handling for the `muyiwa` Edge Function. Pure: all I/O goes through
// MuyiwaStore (user-scoped database access) and IntentProvider (the LLM).
import { RequestError } from "./errors.ts";
export { RequestError };
import { t } from "./i18n.ts";
import { parseAmountTextToKobo, formatKobo } from "./money.ts";
import type { VoiceRequest } from "./audio.ts";
import { toBase64 } from "./audio.ts";
import { isExplicitCancellation, isExplicitConfirmation } from "./confirmation.ts";
import { NO_PROGRESS, TurnProgress, type ProgressSink } from "./progress.ts";
import { validateAnalysis } from "./agent/analysis.ts";
import { runAnalysis } from "./agent/run.ts";
import { agentText } from "./agent/text.ts";
import { voiceCommand } from "./voice-commands.ts";
import { applyAmountAnswer, applyChoice, plan, PlanDataError, qtyText, spokenSummary, type Outcome, type PlanContext } from "./planner.ts";
import { ExtractionError, mergeExtraction, validateExtraction, validateVoiceInterpretation } from "./schema.ts";
import { validateLanguageId } from "./speech/language-detector.ts";
import { isOnlyLanguageRequest, languageAck, resolveLanguage, type LanguageState } from "./language-state.ts";
import { detectSmallTalk } from "./small-talk.ts";
import { routeVoiceTurn } from "./speech/router.ts";
import { amendDraft, deriveFocus, lastSavedDraft, parseCorrection } from "./conversation.ts";
import { fastExtraction } from "./fast-path.ts";
import { autoSaveDecision } from "./autosave.ts";
import { memoryOutcome } from "./memory.ts";
import { planSteps } from "./agent/steps.ts";
import type { RoutingConfig, SttProvider } from "./speech/types.ts";
import type {
  AssistantData,
  Draft,
  Extraction,
  FinalStage,
  IntentProvider,
  Lang,
  MuyiwaStore,
  Navigation,
  OperationKind,
  ProviderFailure,
  ProviderResult,
  AgentTaskRow,
  ConversationFocus,
  CustomerRow,
  StoredMessage,
  TurnRecord,
  VoiceInterpretation,
} from "./types.ts";

export const MAX_MESSAGE_CHARS = 1000;
/** Recent turns sent to the model. Kept short: focus (below) carries "who/what" without resending the chat. */
const HISTORY_TURNS = 5;
export const RATE_LIMIT_PER_MINUTE = 15;
const WRITE_INTENTS: ReadonlySet<string> = new Set(["record_sale", "record_expense", "record_repayment", "create_customer", "stock_update", "void_record"]);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type MuyiwaRequest =
  | { action: "message"; conversation_id: string | null; text: string; client_turn_id?: string }
  | { action: "confirm" | "cancel"; conversation_id: string; operation_id: string; client_turn_id?: string }
  | { action: "resume_task"; task_id: string };

/** Per-request options shared by every handler. `signal` aborts when the trader interrupts (client disconnect). */
export type TurnOptions = { now?: Date; log?: (m: Metric) => void; language?: LanguageOptions; liveInfo?: boolean; signal?: AbortSignal };

/** Why a voice turn produced no stored messages. The recording is kept by the browser for an explicit retry. */
export type TurnFailure = {
  code: ProviderFailure | "no_speech" | "unclear" | "too_fast";
  message: string;
  retryable: boolean;
};

/**
 * One response shape for every turn. `navigate` (if present) is a path from the
 * server's allowlist; `failure` means nothing was stored for this turn.
 */
export type MuyiwaResponse = {
  conversation_id: string;
  messages: StoredMessage[];
  navigate?: Navigation | null;
  failure?: TurnFailure;
  replayed?: boolean;
};
export type Metric = Record<string, string | number | boolean | null>;

export function parseRequest(body: unknown): MuyiwaRequest {
  if (typeof body !== "object" || body === null) throw new RequestError(400, "Invalid request body.");
  const b = body as Record<string, unknown>;
  const conv = b.conversation_id ?? null;
  if (conv !== null && (typeof conv !== "string" || !UUID.test(conv))) throw new RequestError(400, "Invalid conversation_id.");
  if (b.action === "message") {
    if (typeof b.text !== "string") throw new RequestError(400, "text is required.");
    const text = b.text.trim();
    if (!text) throw new RequestError(400, "Message is empty.");
    if (text.length > MAX_MESSAGE_CHARS) throw new RequestError(400, `Message is longer than ${MAX_MESSAGE_CHARS} characters.`);
    const turn = b.client_turn_id;
    if (turn !== undefined && turn !== null && (typeof turn !== "string" || !UUID.test(turn))) {
      throw new RequestError(400, "Invalid client_turn_id.");
    }
    return {
      action: "message",
      conversation_id: conv as string | null,
      text,
      ...(typeof turn === "string" ? { client_turn_id: turn.toLowerCase() } : {}),
    };
  }
  if (b.action === "confirm" || b.action === "cancel") {
    if (typeof b.operation_id !== "string" || !UUID.test(b.operation_id)) throw new RequestError(400, "Invalid operation_id.");
    if (conv === null) throw new RequestError(400, "conversation_id is required.");
    const turn = b.client_turn_id;
    if (turn !== undefined && turn !== null && (typeof turn !== "string" || !UUID.test(turn))) {
      throw new RequestError(400, "Invalid client_turn_id.");
    }
    return {
      action: b.action,
      conversation_id: conv as string,
      operation_id: b.operation_id,
      ...(typeof turn === "string" ? { client_turn_id: turn.toLowerCase() } : {}),
    };
  }
  if (b.action === "resume_task") {
    if (typeof b.task_id !== "string" || !UUID.test(b.task_id)) throw new RequestError(400, "Invalid task_id.");
    return { action: "resume_task", task_id: b.task_id.toLowerCase() };
  }
  throw new RequestError(400, "Unknown action.");
}

const CANCEL_WORDS = /^(cancel|no|nope|forget it|never mind|nevermind|leave am|leave it|no be am|rara|fi sile|e fi sile|fagile)[.!]*$/i;
/** Affirmative-sounding replies that are NOT explicit enough to move money. */
const SOFT_YES = /^(yes|yeah|yep|ok|okay|alright|sure|fine|confirm|go ahead|correct|na so|e correct|beeni|bẹẹni|o ya|oya|ehen)( (please|o|sir|ma|abeg|now))?[.!]*$/i;

function lagosToday(now: Date): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Africa/Lagos" }).format(now);
}

function failureText(lang: Lang, error: ProviderFailure): string {
  if (error === "cancelled") return t(lang, "ai_cancelled");
  if (error === "timeout") return t(lang, "ai_timeout");
  if (error === "rate_limited") return t(lang, "ai_busy");
  if (error === "malformed") return t(lang, "ai_malformed");
  return t(lang, "ai_unavailable");
}

function lastAssistant(messages: StoredMessage[]): StoredMessage | undefined {
  for (let i = messages.length - 1; i >= 0; i--) if (messages[i].role === "assistant") return messages[i];
  return undefined;
}

async function extractWithOneRetry(provider: IntentProvider, req: Parameters<IntentProvider["extract"]>[0]) {
  // Typed messages only: one retry on malformed output. Voice turns never retry (one inference per turn).
  let result: ProviderResult = await provider.extract(req);
  let extraction: Extraction | null = null;
  for (let attempt = 0; attempt < 2; attempt++) {
    if (!result.ok) {
      // Only malformed output is retried; timeouts/rate limits are not hammered.
      if (result.error !== "malformed" || attempt === 1) return { result, extraction: null };
    } else {
      try {
        extraction = validateExtraction(result.raw);
        return { result, extraction };
      } catch (e) {
        if (!(e instanceof ExtractionError) || attempt === 1) return { result: { ok: false, error: "malformed" } as ProviderResult, extraction: null };
      }
    }
    result = await provider.extract(req);
  }
  return { result, extraction };
}

// ── Conversation state shared by typed and spoken turns ──────────────────
type Pending = { operationId: string; kind: OperationKind; preview: Record<string, unknown> };
type TurnState = {
  conversationId: string;
  prior: StoredMessage[];
  lastData: AssistantData | null;
  draft: Draft | null;
  pending: Pending | null;
  /** The conversation language (see language-state.ts): replies use it unless the trader changes it. */
  lang: Lang;
  /** null when nothing is established in this conversation or any earlier one. */
  established: Lang | null;
  /** The trader's name for the assistant (display only; default Muyiwa). */
  assistantName: string;
  /** The trader's auto-save setting (undefined until migration 17: treated as on). */
  autoSave: boolean | undefined;
  today: string;
  /** Who and what the conversation is about (from stored cards), for "he", "that" and "another one". */
  focus: ConversationFocus;
  /** The draft behind the proposal in Muyiwa's last message, if any (for "change the quantity to five"). */
  proposalDraft: Draft | null;
};

async function loadState(store: MuyiwaStore, conversationId: string, now: Date, excludeId?: string): Promise<TurnState> {
  const recent = await store.recentMessages(conversationId, HISTORY_TURNS * 2 + 1);
  const prior = recent.filter((m) => m.id !== excludeId);
  const lastData = lastAssistant(prior)?.structured_data ?? null;
  // An open question survives an error and a general side answer (see planFromExtraction).
  const draft = lastData?.type === "clarification" || lastData?.type === "error" || lastData?.general ? (lastData.draft ?? null) : null;
  // Only the proposal in Muyiwa's LAST message can be decided by a typed/spoken reply.
  const pending: Pending | null =
    lastData?.type === "proposal" && lastData.operation_id && lastData.card?.type === "proposal"
      ? { operationId: lastData.operation_id, kind: lastData.card.kind, preview: lastData.card.preview }
      : null;
  // Conversation language: this conversation's last reply, else the trader's most recent reply in
  // any conversation (their preference carries into new chats). Never the language of a name.
  const prefs = await store.preferences();
  const preferred = prefs && prefs.reply_language !== "auto" ? prefs.reply_language : null;
  // History first; the saved preference only for a trader with no replies anywhere yet.
  const established = draft?.language ?? lastData?.language ?? (await store.lastReplyLanguage(conversationId)) ?? preferred;
  return {
    conversationId,
    prior,
    lastData,
    draft,
    pending,
    lang: established ?? "en",
    established,
    assistantName: prefs?.assistant_name ?? "Muyiwa",
    autoSave: prefs?.auto_save,
    today: lagosToday(now),
    focus: deriveFocus(prior),
    proposalDraft: pending && lastData?.draft ? lastData.draft : null,
  };
}

function providerHistory(state: TurnState) {
  return state.prior.slice(-HISTORY_TURNS * 2).map((m) => ({
    role: m.role === "user" ? ("trader" as const) : ("muyiwa" as const),
    text: m.content.slice(0, 240),
  }));
}

/** Which provider answered (when a backup did), recorded on the reply so the app can say so. */
function servedBy(provider: IntentProvider): AssistantData["served_by"] | undefined {
  const r = provider.lastRoute;
  if (!r || !r.provider || !r.degraded) return undefined;
  return { provider: r.provider, degraded: true, ...(r.transcribedBy ? { transcribed_by: r.transcribedBy } : {}) };
}

/** Tappable follow-ups that fit the reply (each is understood by the fast path when sent back). */
function suggestionsFor(o: Outcome): string[] | undefined {
  const d = o.data;
  if (d.type === "clarification" || d.type === "proposal" || d.type === "error") return undefined;
  const c = d.card;
  if (c?.type === "balance") return c.outstanding_kobo > 0 ? [`Remind ${c.customer_name} to pay`, `Show ${c.customer_name}'s history`] : [`Show ${c.customer_name}'s history`];
  if (c?.type === "summary") return c.period === "today" ? ["Who owes me?", "This week's summary", "Check my stock"] : ["Who owes me?", "Check my stock"];
  if (c?.type === "debtors" && c.rows[0]) return [`Remind ${c.rows[0].name} to pay`, `How much does ${c.rows[0].name} owe?`];
  if (c?.type === "result" && c.kind === "sale") {
    const who = c.result.customer_name ? String(c.result.customer_name) : null;
    return who ? ["Add another one", `How much does ${who} owe?`] : ["Add another one", "Today's sales"];
  }
  if (c?.type === "result" && c.kind === "repayment") return ["Who owes me?"];
  if (c?.type === "stock" && c.low_count > 0) return ["Check my stock"];
  return undefined;
}

function finishOutcome(o: Outcome, provider: IntentProvider | null, path: "fast" | "ai" | null): Outcome {
  const served = provider && path === "ai" ? servedBy(provider) : undefined;
  const sug = suggestionsFor(o);
  return {
    ...o,
    data: {
      ...o.data,
      ...(served ? { served_by: served } : {}),
      ...(path ? { path } : {}),
      ...(sug && !o.data.suggestions ? { suggestions: sug } : {}),
    },
  };
}

function pendingSummary(state: TurnState) {
  return state.pending ? { kind: state.pending.kind, summary: spokenSummary("en", state.pending.kind, state.pending.preview) } : null;
}

const simple = (lang: Lang, type: AssistantData["type"], text: string, keep: Draft | null = null): Outcome => ({
  text,
  data: { type, language: lang, draft: keep },
});

/** Cancel via the existing database operation. */
async function cancelOutcome(store: MuyiwaStore, operationId: string, lang: Lang, progress: ProgressSink = NO_PROGRESS): Promise<Outcome> {
  progress.emit("executing_action", "cancel");
  const { data, error } = await store.rpc<{ status: string }>("assistant_cancel_operation", { p_operation_id: operationId });
  if (error) {
    return {
      text: error.hint === "operation_not_found" ? t(lang, "no_longer_active") : t(lang, "confirm_failed", { reason: error.message }),
      data: { type: "error", language: lang, draft: null, operation_id: operationId },
      final: { stage: "failed", detail: "cancel_failed" },
    };
  }
  const cancelled = data?.status === "cancelled";
  return {
    text: cancelled ? t(lang, "cancelled") : t(lang, "no_longer_active"),
    data: { type: "info", language: lang, draft: null, operation_id: operationId },
    final: { stage: cancelled ? "cancelled" : "completed", detail: cancelled ? null : "inactive" },
  };
}

/** The final task stage for an outcome. Success is "completed: saved" only when the database confirmed the write. */
export function finalStage(o: Outcome): FinalStage {
  if (o.final) return o.final;
  const d = o.data;
  if (d.type === "proposal") return { stage: "awaiting_confirmation", detail: d.card?.type === "proposal" ? d.card.kind : null };
  if (d.type === "result") return { stage: "completed", detail: "saved" };
  if (d.type === "error") return { stage: "failed", detail: "error" };
  if (d.navigate) return { stage: "completed", detail: "navigated" };
  if (d.voice) return { stage: "completed", detail: "voice_command" };
  return { stage: "completed", detail: "answered" };
}

/** "stop", "repeat that", "speak slower", "don't speak": about Muyiwa's voice, never about records. */
function commandOutcome(state: TurnState, words: string, metric: Metric): Outcome | null {
  const cmd = voiceCommand(words);
  if (!cmd) return null;
  metric.path = `voice_${cmd}`;
  const lang = state.lang;
  let target: string | null = null;
  if (cmd === "repeat" || cmd === "slower") {
    for (let i = state.prior.length - 1; i >= 0; i--) {
      const m = state.prior[i];
      if (m.role === "assistant" && m.structured_data?.speech !== null && !m.structured_data?.voice) {
        target = m.id;
        break;
      }
    }
  }
  const key = cmd === "repeat" && !target ? "voice_nothing" : (`voice_${cmd}` as const);
  return {
    text: t(lang, key),
    // Keep the conversation's draft so a half-finished task continues after "stop".
    data: { type: "info", language: lang, draft: state.draft, speech: null, voice: { command: cmd, target } },
  };
}

/**
 * Deterministic decisions on the pending card from the trader's own words
 * (typed text, or the transcript of a spoken turn). Returns null if the words
 * are not a decision. A financial write happens ONLY for an explicit,
 * unconditional confirmation of the single proposal in Muyiwa's last message.
 */
async function decideFromWords(
  store: MuyiwaStore,
  state: TurnState,
  words: string,
  metric: Metric,
  progress: ProgressSink = NO_PROGRESS,
): Promise<Outcome | null> {
  const lang = state.lang;
  const command = commandOutcome(state, words, metric);
  if (command) return command;
  const cancelling = CANCEL_WORDS.test(words) || isExplicitCancellation(words);
  const confirming = !cancelling && isExplicitConfirmation(words);
  // "Save this" must work even when Muyiwa has said something else since the card (a look-up, a side
  // answer): the open proposal is found in the database, not only in the last message.
  const pending = state.pending ?? (cancelling || confirming ? await findPending(store, state) : null);
  if (cancelling) {
    metric.path = "deterministic_cancel";
    if (pending) return cancelOutcome(store, pending.operationId, lang, progress);
    return simple(lang, "info", state.draft ? t(lang, "cancelled") : t(lang, "nothing_to_cancel"));
  }
  if (pending && confirming) {
    metric.path = "spoken_confirm";
    return confirmOutcome(store, pending.operationId, lang, pending.preview, progress, pending.kind);
  }
  if (state.pending && SOFT_YES.test(words.trim())) {
    metric.path = "confirm_unclear";
    return simple(lang, "info", t(lang, "confirm_unclear"));
  }
  return null;
}

/** The open proposal of this conversation: the last message's card, else the newest unexpired one in the database. */
async function findPending(store: MuyiwaStore, state: TurnState): Promise<Pending | null> {
  if (state.pending) return state.pending;
  try {
    return (await store.latestPending?.(state.conversationId)) ?? null;
  } catch {
    return null;
  }
}

/**
 * Prototype 1.5: the trader's clear instruction authorises the save. The planner has already produced a
 * database-priced proposal; if the words were an unambiguous instruction (see autosave.ts) this confirms
 * it through the SAME operation the Save button uses. The reply says "saved" only when the database did.
 * On failure the proposal is returned unchanged (with a note) so Retry / Save still works.
 */
async function autoSave(store: MuyiwaStore, state: TurnState, words: string, o: Outcome, progress: ProgressSink, signal?: AbortSignal, audioUnclear = false): Promise<Outcome> {
  const d = o.data;
  if (d.type !== "proposal" || !d.operation_id || d.card?.type !== "proposal" || d.amended || signal?.aborted) return o;
  const card = d.card;
  const decision = autoSaveDecision({ words, kind: card.kind, preview: card.preview, notes: card.notes ?? [], prefEnabled: state.autoSave, audioUnclear });
  if (!decision.save) return o;
  const saved = await confirmOutcome(store, d.operation_id, state.lang, card.preview, progress, card.kind);
  if (saved.data.type === "result") {
    // The proposal message is never stored, so the result keeps its draft ("add another one" / "change that").
    return { ...saved, data: { ...saved.data, autosaved: true, draft: d.draft ?? null } };
  }
  return {
    text: `${t(state.lang, "save_failed_note")} ${o.text}`,
    data: { ...d, save_failed: true },
    final: { stage: "failed", detail: "not_saved" },
  };
}

/** A quick-reply choice or a bare amount answering Muyiwa's last question. */
async function answerFromWords(ctx: PlanContext, state: TurnState, words: string, metric: Metric): Promise<Outcome | null> {
  const draft = state.draft;
  if (!draft?.awaiting) return null;
  const chosen = applyChoice(draft, words);
  if (chosen === "cancel") {
    metric.path = "deterministic_choice";
    return simple(state.lang, "info", t(state.lang, "cancelled"));
  }
  if (chosen) {
    metric.path = "deterministic_choice";
    return plan(ctx, chosen);
  }
  const filled = applyAmountAnswer(draft, words, parseAmountTextToKobo(words));
  if (filled) {
    metric.path = "deterministic_amount";
    return plan(ctx, filled);
  }
  return null;
}

/** After the model: turn a validated extraction into exactly one outcome. */
async function planFromExtraction(ctx: PlanContext, state: TurnState, extraction: Extraction, lang: Lang): Promise<Outcome> {
  if (extraction.intent === "cancel") {
    if (state.pending) return cancelOutcome(ctx.store, state.pending.operationId, lang, ctx.progress);
    return simple(lang, "info", state.draft ? t(lang, "cancelled") : t(lang, "nothing_to_cancel"));
  }
  if (extraction.intent === "confirm") {
    // The model's label alone never confirms: the words did not pass the explicit check.
    return simple(lang, "info", state.pending ? t(lang, "confirm_unclear") : t(lang, "nothing_to_confirm"));
  }
  if (extraction.intent === "general" && state.draft?.awaiting) {
    // A side question while Muyiwa is waiting for an answer: answer it and keep
    // the open request, so the trader can still reply to the earlier question.
    const o = await plan(ctx, { intent: "general", language: lang, extraction, resolved: {}, awaiting: null });
    return { ...o, data: { ...o.data, draft: state.draft } };
  }
  let next: Draft;
  if (extraction.intent === "continue") {
    if (!state.draft) return simple(lang, "info", t(lang, "help"));
    next = { ...state.draft, language: lang, awaiting: null, extraction: mergeExtraction(state.draft.extraction, extraction) };
  } else {
    next = { intent: extraction.intent, language: lang, extraction, resolved: {}, awaiting: null };
  }
  return plan(ctx, next);
}

/**
 * "Don't save that yet", "change the quantity to five", "add another one": the trader corrects or
 * repeats without starting over. Every path ends in a NEW proposal (needs an explicit yes) or a cancel.
 */
async function correctionOutcome(ctx: PlanContext, state: TurnState, words: string, metric: Metric): Promise<Outcome | null> {
  if (state.draft?.awaiting) return null; // Muyiwa asked a question: the answer handling owns this turn
  const c = parseCorrection(words);
  if (!c) return null;
  const lang = state.lang;
  if (c.kind === "hold") {
    const open = await findPending(ctx.store, state);
    if (!open) return null; // nothing waiting: let the normal cancel handling reply
    metric.path = "correction_hold";
    const o = await cancelOutcome(ctx.store, open.operationId, lang, ctx.progress);
    return o.final?.stage === "cancelled" ? { ...o, text: t(lang, "not_saved_yet") } : o;
  }
  if (c.kind === "another") {
    const base = state.pending ? state.proposalDraft : lastSavedDraft(state.prior, "sale");
    metric.path = "correction_another";
    if (!base || base.intent !== "record_sale") return simple(lang, "info", t(lang, "another_nothing"));
    return plan(ctx, { ...base, language: lang, awaiting: null });
  }
  if (!state.pending && state.lastData?.type === "result" && state.lastData.card?.type === "result") {
    metric.path = "correction_saved";
    return simple(lang, "info", t(lang, "saved_cannot_amend"));
  }
  if (!state.pending) return simple(lang, "info", t(lang, "amend_nothing"));
  if (!state.proposalDraft) return simple(lang, "info", t(lang, "amend_nothing"));
  const next = amendDraft(state.proposalDraft, state.pending.kind, c);
  if (!next) return simple(lang, "info", t(lang, "amend_nothing"));
  metric.path = `correction_${c.kind}`;
  // Preparing the new card cancels the old one in this conversation (database rule), so only one stays actionable.
  const o = await plan(ctx, { ...next, language: lang });
  return o.data.type === "proposal" ? { ...o, text: `${t(lang, "amended")} ${o.text}`, data: { ...o.data, amended: true } } : o;
}

/**
 * The trader changed what a RUNNING or paused analysis should do ("actually compare it with last week").
 * Uses the Phase 2 instruction version: the old worker is fenced out, the task keeps finished steps
 * that still apply, and this request runs the new instruction to completion.
 */
async function redirectOutcome(ctx: PlanContext, task: AgentTaskRow, extraction: Extraction, lang: Lang, request: string, metric: Metric): Promise<Outcome | null> {
  const spec = extraction.analysis;
  if (!spec || task.instruction_version === undefined) return null;
  const { steps } = planSteps(spec, ctx.store.businessId, ctx.today);
  const r = await ctx.store.rpc<{ applied: boolean; reason?: string }>("agent_task_redirect", {
    p_task_id: task.id,
    p_expected_version: task.instruction_version,
    p_kind: spec.kind,
    p_params: { period: spec.period, compare: spec.compare, horizon: spec.horizon, product: spec.product, topic: spec.topic },
    p_plan: steps.map((s) => ({ id: s.id, tool: s.rpc })),
    p_request: request.slice(0, 600),
  });
  metric.path = "task_redirect";
  metric.redirect = r.error ? "error" : r.data?.applied ? "applied" : r.data?.reason ?? "refused";
  if (r.error || !r.data?.applied) return null; // conflict / finished / cancel pending: handle as a new request
  const fresh = await ctx.store.agentTask(task.id);
  if (!fresh) return null;
  ctx.progress?.emit("understood", "analyze", lang);
  return resumeOutcome(ctx.store, ctx.agent?.provider ?? null, fresh, lang, ctx.progress ?? NO_PROGRESS);
}

export type LanguageOptions = { autoSwitch?: boolean };

/** Replies say the trader's chosen assistant name. Display only: nothing else depends on it. */
function named(o: Outcome, name: string): Outcome {
  if (!name || name === "Muyiwa") return o;
  const swap = (x: string) => x.replace(/\bMuyiwa\b/g, name);
  return { ...o, text: swap(o.text), data: o.data.speech ? { ...o.data, speech: swap(o.data.speech) } : o.data };
}

/** "Thanks", "are you there?", "good morning" … typed on their own: answered from templates, no model call. */
function smallTalkOutcome(state: TurnState, text: string): Outcome | null {
  if (state.draft?.awaiting || state.pending) return null; // never step on an open question or card
  const st = detectSmallTalk(text);
  if (!st) return null;
  const lang = state.established ?? st.lang;
  const body = st.kind === "greeting" ? t(lang, "greeting") : st.kind === "capabilities" ? `${t(lang, "capabilities")} ${t(lang, "help")}` : t(lang, st.kind);
  return simple(lang, "info", body, null);
}

/** The reply language for this turn, from the conversation language and the whole message (names excluded). */
function turnLanguage(state: TurnState, extraction: Extraction, text: string, opts: LanguageOptions): LanguageState {
  return resolveLanguage({
    established: state.established,
    utterance: extraction.language,
    text,
    names: [extraction.customer_name, ...extraction.items.map((i) => i.description)],
    autoSwitch: opts.autoSwitch === true,
  });
}

/** "Speak Yoruba from now on" on its own: acknowledged without a model call, in the new language. */
function languageRequestOutcome(state: TurnState, text: string, opts: LanguageOptions): Outcome | null {
  if (!isOnlyLanguageRequest(text)) return null;
  const ls = resolveLanguage({ established: state.established, utterance: "mixed", text, names: [], autoSwitch: opts.autoSwitch === true });
  const o = simple(ls.response, "info", languageAck(ls), null);
  return withLanguageState(o, ls);
}

function withLanguageState(o: Outcome, ls: LanguageState): Outcome {
  return { ...o, data: { ...o.data, language_state: { utterance: ls.utterance, switched: ls.switched, ...(ls.unsupported_request ? { unsupported_request: ls.unsupported_request } : {}) } } };
}

function turnRecord(conversationId: string, messages: StoredMessage[], navigate?: Navigation | null): TurnRecord {
  return { conversation_id: conversationId, message_ids: messages.map((m) => m.id), navigate: navigate ?? null };
}

/** Replays a completed turn without calling the model or preparing anything again. */
async function replay(store: MuyiwaStore, conversationId: string, rec: TurnRecord | null): Promise<MuyiwaResponse> {
  const messages = rec?.message_ids?.length ? await store.messagesByIds(conversationId, rec.message_ids) : [];
  return { conversation_id: conversationId, messages, navigate: rec?.navigate ?? null, replayed: true };
}

export async function handleMessage(
  store: MuyiwaStore,
  provider: IntentProvider,
  req: Extract<MuyiwaRequest, { action: "message" }>,
  opts: TurnOptions = {},
): Promise<MuyiwaResponse> {
  const started = Date.now();
  const metric: Metric = { evt: "muyiwa_message", model: provider.model, path: "llm", inferences: 0 };
  const turnId = req.client_turn_id;
  const earlier = turnId && !req.conversation_id ? await store.turnConversation(turnId) : null;
  const conversationId = await store.ensureConversation(req.conversation_id ?? earlier);
  if (turnId) {
    const claim = await store.claimTurn(turnId, conversationId, "text");
    if (claim.state === "completed") return replay(store, conversationId, claim.response);
    if (claim.state === "processing") throw new RequestError(409, "That message is still being processed.");
  }
  const progress = turnId ? new TurnProgress(store, turnId) : NO_PROGRESS;
  try {
    const { res, final } = await processText(store, provider, conversationId, req.text, metric, opts.now ?? new Date(), progress, opts.language, turnId ?? null, opts.liveInfo === true, opts.signal);
    await progress.flush();
    if (turnId) await store.completeTurn(turnId, "completed", turnRecord(conversationId, res.messages, res.navigate), final);
    opts.log?.({ ...metric, ms: Date.now() - started, stage: final.stage, events: progressCount(progress) });
    return res;
  } catch (e) {
    await progress.flush();
    if (turnId) await store.completeTurn(turnId, "failed", null).catch(() => {});
    throw e;
  }
}

function progressCount(p: ProgressSink): number {
  return p instanceof TurnProgress ? p.emitted.length : 0;
}

async function processText(
  store: MuyiwaStore,
  provider: IntentProvider,
  conversationId: string,
  text: string,
  metric: Metric,
  now: Date,
  progress: ProgressSink = NO_PROGRESS,
  langOpts: LanguageOptions = {},
  turnId: string | null = null,
  liveInfo = false,
  signal?: AbortSignal,
): Promise<{ res: MuyiwaResponse; final: FinalStage }> {
  const recentUser = await store.countRecentUserMessages(60);
  const userMsg = await store.addUserMessage(conversationId, text);
  const state = await loadState(store, conversationId, now, userMsg.id);
  const ctx: PlanContext = { store, conversationId, today: state.today, progress, live: { enabled: liveInfo }, agent: { provider, taskKey: turnId ?? crypto.randomUUID(), request: text, metric, signal } };

  let path: "fast" | "ai" | null = null;
  const reply = async (o0: Outcome): Promise<{ res: MuyiwaResponse; final: FinalStage }> => {
    const o = named(finishOutcome(await autoSave(store, state, text, o0, progress, signal), provider, path), state.assistantName);
    const msg = await store.addAssistantMessage(conversationId, o.text, o.data);
    metric.outcome = o.data.type;
    return { res: { conversation_id: conversationId, messages: [userMsg, msg], navigate: o.data.navigate ?? null }, final: finalStage(o) };
  };

  try {
    if (recentUser >= RATE_LIMIT_PER_MINUTE) {
      metric.path = "rate_limited";
      return reply(simple(state.lang, "error", t(state.lang, "too_fast"), state.draft));
    }
    // ── Deterministic handling first (no model call) ─────────────────────
    const langOnly = languageRequestOutcome(state, text, langOpts);
    if (langOnly) {
      metric.path = "language_request";
      return reply(langOnly);
    }
    const small = smallTalkOutcome(state, text);
    if (small) {
      metric.path = "small_talk";
      return reply(small);
    }
    const remembered = await memoryOutcome(store, conversationId, text, state.lang);
    if (remembered) {
      metric.path = "memory";
      return reply(remembered);
    }
    // "resume" / "pause" / "cancel that" belong to an unfinished task, but only when nothing else is waiting on an answer.
    const taskWords = await taskControlFromWords(store, provider, state, text, metric);
    if (taskWords) return reply(taskWords);
    const corrected = await correctionOutcome(ctx, state, text, metric);
    if (corrected) return reply(corrected);
    const decided = (await decideFromWords(store, state, text, metric, progress)) ?? (await answerFromWords(ctx, state, text, metric));
    if (decided) return reply(decided);

    // ── Fast path: a common request understood by rules, no model call ────
    if (!state.draft?.awaiting) {
      const quick = fastExtraction(text, state.focus);
      // With a card waiting, only look-ups go fast; a new write is left to the model (it may be a correction).
      if (quick && !(state.pending && WRITE_INTENTS.has(quick.intent))) {
        metric.path = "fast_path";
        metric.intent = quick.intent;
        path = "fast";
        const ls = turnLanguage(state, quick, text, langOpts);
        progress.emit("understood", quick.intent, ls.response);
        return reply(withLanguageState(await planFromExtraction(ctx, state, quick, ls.response), ls));
      }
    }

    // ── Model: intent extraction only ────────────────────────────────────
    if (signal?.aborted) return reply({ ...simple(state.lang, "info", t(state.lang, "interrupted"), state.draft), final: { stage: "cancelled", detail: "interrupted" } });
    const active = (await store.activeAgentTasks().catch(() => [] as AgentTaskRow[])).find((a) => a.status !== "completed" && a.status !== "failed" && a.status !== "cancelled") ?? null;
    const t0 = Date.now();
    progress.emit("interpreting");
    path = "ai";
    const { result, extraction } = await extractWithOneRetry(provider, {
      message: text,
      history: providerHistory(state),
      draft: state.draft,
      pending: pendingSummary(state),
      today: state.today,
      replyLanguage: state.lang,
      focus: state.focus,
      activeTask: active ? { kind: active.kind, period: String((active.params as Record<string, unknown>).period ?? "") } : null,
      signal,
    });
    metric.provider = provider.lastRoute?.provider ?? null;
    if (signal?.aborted) {
      // The trader interrupted while the model was working: say so, save nothing, keep any open question.
      metric.path = "interrupted";
      return reply({ ...simple(state.lang, "info", t(state.lang, "interrupted"), state.draft), final: { stage: "cancelled", detail: "interrupted" } });
    }
    metric.inferences = 1;
    metric.llm_ms = Date.now() - t0;
    if (result.ok && result.usage) {
      metric.in_tokens = result.usage.inputTokens ?? null;
      metric.out_tokens = result.usage.outputTokens ?? null;
    }
    if (!extraction) {
      const err = result.ok ? "malformed" : result.error;
      metric.llm_error = err;
      return reply({ ...simple(state.lang, "error", failureText(state.lang, err), state.draft), final: { stage: "failed", detail: err } });
    }
    metric.intent = extraction.intent;
    const ls = turnLanguage(state, extraction, text, langOpts);
    metric.utterance_lang = extraction.language;
    metric.reply_lang = ls.response;
    metric.lang_switch = ls.switched;
    progress.emit("understood", extraction.intent, ls.response);
    if (active && extraction.intent === "analyze" && extraction.analysis?.relation === "modify") {
      const redirected = await redirectOutcome(ctx, active, extraction, ls.response, text, metric);
      if (redirected) return reply(withLanguageState(redirected, ls));
    }
    return reply(withLanguageState(await planFromExtraction(ctx, state, extraction, ls.response), ls));
  } catch (e) {
    if (e instanceof RequestError) throw e;
    metric.error = e instanceof PlanDataError ? "data" : "internal";
    return reply({ ...simple(state.lang, "error", t(state.lang, "data_unavailable"), state.draft), final: { stage: "failed", detail: "data" } });
  }
}

/**
 * One completed spoken turn. Contract:
 *  - exactly ONE model call (audio + context in, transcript + interpretation out), never retried here;
 *  - nothing is stored until the model has produced a transcript;
 *  - the transcript becomes the user's message, then the normal planner runs;
 *  - a duplicate client_turn_id replays the stored result (no model call, nothing prepared again);
 *  - on failure nothing is stored, the turn is marked failed and the browser keeps the recording.
 */
export async function handleVoice(
  store: MuyiwaStore,
  provider: IntentProvider,
  req: VoiceRequest,
  opts: TurnOptions & { routing?: { config: RoutingConfig; stt: SttProvider | null } } = {},
): Promise<MuyiwaResponse> {
  const started = Date.now();
  const routing = opts.routing?.config.enabled ? opts.routing : null;
  const metric: Metric = {
    evt: "muyiwa_voice", model: provider.model, path: "llm", inferences: 0,
    audio_bytes: req.audio.byteLength, duration_ms: req.duration_ms, mime: req.mime_type,
  };
  // A retry after a lost response may not know the conversation the first attempt created.
  const earlier = req.conversation_id ? null : await store.turnConversation(req.client_turn_id);
  const conversationId = await store.ensureConversation(req.conversation_id ?? earlier);
  const claim = await store.claimTurn(req.client_turn_id, conversationId, "voice");
  if (claim.state === "completed") {
    opts.log?.({ ...metric, path: "replay" });
    return replay(store, conversationId, claim.response);
  }
  if (claim.state === "processing") throw new RequestError(409, "That recording is still being processed.");
  const progress = new TurnProgress(store, req.client_turn_id);

  const fail = async (code: TurnFailure["code"], lang: Lang, retryable: boolean): Promise<MuyiwaResponse> => {
    await progress.flush();
    await store.completeTurn(req.client_turn_id, "failed", null, { stage: "failed", detail: code });
    const message =
      code === "no_speech" ? t(lang, "no_speech")
      : code === "unclear" ? t(lang, "voice_unclear")
      : code === "too_fast" ? t(lang, "too_fast")
      : failureText(lang, code as ProviderFailure);
    opts.log?.({ ...metric, outcome: "failure", failure: code, ms: Date.now() - started });
    return { conversation_id: conversationId, messages: [], failure: { code, message, retryable } };
  };

  try {
    const now = opts.now ?? new Date();
    const state = await loadState(store, conversationId, now);
    const recentUser = await store.countRecentUserMessages(60);
    if (Math.max(claim.recent_count - 1, recentUser) >= RATE_LIMIT_PER_MINUTE) {
      metric.path = "rate_limited";
      return fail("too_fast", state.lang, true);
    }

    // ── First (and usually only) inference for this turn ─────────────────
    // With routing on, the same call also identifies the spoken language.
    const t0 = Date.now();
    progress.emit("interpreting", routing ? "language" : null);
    const context = { history: providerHistory(state), draft: state.draft, pending: pendingSummary(state), today: state.today, replyLanguage: state.lang, focus: state.focus, signal: opts.signal };
    const result = await provider.extract({
      ...context,
      message: null,
      audio: { mimeType: req.mime_type, base64: toBase64(req.audio), durationMs: req.duration_ms },
      ...(routing ? { identifyLanguage: true } : {}),
    });
    const served = servedBy(provider);
    metric.provider = provider.lastRoute?.provider ?? null;
    if (served?.transcribed_by) metric.stt_fallback = served.transcribed_by;
    // Interrupted while Muyiwa was listening/thinking: nothing is stored; the browser already moved on.
    if (opts.signal?.aborted) return fail("cancelled", state.lang, false);
    metric.inferences = 1;
    metric.llm_ms = Date.now() - t0;
    if (result.ok && result.usage) {
      metric.in_tokens = result.usage.inputTokens ?? null;
      metric.out_tokens = result.usage.outputTokens ?? null;
      metric.audio_tokens = result.usage.audioTokens ?? null;
    }
    if (!result.ok) {
      metric.llm_error = result.error;
      return fail(result.error, state.lang, result.error !== "not_configured");
    }
    let voice: VoiceInterpretation;
    try {
      voice = validateVoiceInterpretation(result.raw);
    } catch {
      metric.llm_error = "malformed";
      return fail("malformed", state.lang, true);
    }
    metric.intent = voice.extraction.intent;
    metric.audio_status = voice.audio_status;
    const heardLang = state.lang; // failure messages use the conversation language, never the heard one
    if (voice.audio_status === "no_speech" || !voice.transcript) return fail("no_speech", heardLang, false);
    if (voice.audio_status === "unclear" && (voice.extraction.intent === "unsupported" || voice.extraction.intent === "greeting")) {
      return fail("unclear", heardLang, false);
    }

    // ── Adaptive speech routing (SPEECH_ROUTING=on) ──────────────────────
    // A backup service heard the recording: the confirmation card says so (names and amounts need checking).
    let notes: string[] = served?.transcribed_by ? [t(state.lang, "backup_heard")] : [];
    let transcribedBy: "naijallm" | null = null;
    if (routing && !served?.transcribed_by) {
      try {
        const routed = await routeVoiceTurn({
          first: { transcript: voice.transcript, extraction: voice.extraction, language: validateLanguageId((result.raw as Record<string, unknown>).speech) },
          audio: { bytes: req.audio, mimeType: req.mime_type, durationMs: req.duration_ms },
          provider,
          context,
          customers: async () => {
            const { data, error } = await store.rpc<CustomerRow[]>("get_customer_balances", { p_business_id: store.businessId });
            if (error) throw new PlanDataError(error.message);
            return data ?? [];
          },
          stt: routing.stt,
          config: routing.config,
          progress,
          metric,
        });
        voice = { ...voice, transcript: routed.transcript, extraction: routed.extraction };
        notes = routed.notes;
        if (routed.transcriptProvider === "naijallm") transcribedBy = "naijallm";
        metric.inferences = routed.geminiCalls;
        metric.specialist_calls = routed.specialistCalls;
        metric.intent = voice.extraction.intent;
      } catch (e) {
        // Routing may only improve a turn: on any unexpected error keep pass 1.
        if (e instanceof RequestError) throw e;
        metric.fallback = "routing_error";
        metric.inferences = metric.inferences ?? 1;
      }
    }
    const ls = turnLanguage(state, voice.extraction, voice.transcript, opts.language ?? {});
    const lang = ls.response;
    metric.utterance_lang = voice.extraction.language;
    metric.reply_lang = lang;
    metric.lang_switch = ls.switched;

    // ── From here on, the transcript is the trader's message ────────────
    progress.emit("understood", voice.extraction.intent, lang);
    const userMsg = await store.addUserMessage(conversationId, voice.transcript);
    const ctx: PlanContext = { store, conversationId, today: state.today, progress, notes, live: { enabled: opts.liveInfo === true }, agent: { provider, taskKey: req.client_turn_id, request: voice.transcript, metric, signal: opts.signal } };
    let outcome: Outcome;
    try {
      const langOnly = languageRequestOutcome(state, voice.transcript, opts.language ?? {});
      const active = voice.extraction.intent === "analyze" && voice.extraction.analysis?.relation === "modify"
        ? (await store.activeAgentTasks().catch(() => [] as AgentTaskRow[])).find((a) => !["completed", "failed", "cancelled"].includes(a.status)) ?? null
        : null;
      outcome =
        langOnly ??
        (await memoryOutcome(store, conversationId, voice.transcript, lang)) ??
        (await correctionOutcome(ctx, state, voice.transcript, metric)) ??
        (active ? await redirectOutcome(ctx, active, voice.extraction, lang, voice.transcript, metric) : null) ??
        (await decideFromWords(store, state, voice.transcript, metric, progress)) ??
        (voice.extraction.intent === "confirm" ? null : await answerFromWords(ctx, state, voice.transcript, metric)) ??
        withLanguageState(await planFromExtraction(ctx, state, voice.extraction, lang), ls);
    } catch (e) {
      if (e instanceof RequestError) throw e;
      metric.error = e instanceof PlanDataError ? "data" : "internal";
      outcome = { ...simple(state.lang, "error", t(state.lang, "data_unavailable"), state.draft), final: { stage: "failed", detail: "data" } };
    }
    if (transcribedBy) outcome = { ...outcome, data: { ...outcome.data, transcribed_by: transcribedBy } };
    outcome = await autoSave(store, state, voice.transcript, outcome, progress, opts.signal, voice.audio_status === "unclear");
    outcome = named(finishOutcome(outcome, provider, "ai"), state.assistantName);
    const msg = await store.addAssistantMessage(conversationId, outcome.text, outcome.data);
    const messages = [userMsg, msg];
    const navigate = outcome.data.navigate ?? null;
    const final = finalStage(outcome);
    await progress.flush();
    await store.completeTurn(req.client_turn_id, "completed", turnRecord(conversationId, messages, navigate), final);
    opts.log?.({ ...metric, outcome: outcome.data.type, stage: final.stage, events: progress.emitted.length, ms: Date.now() - started });
    return { conversation_id: conversationId, messages, navigate };
  } catch (e) {
    await progress.flush();
    await store.completeTurn(req.client_turn_id, "failed", null).catch(() => {});
    throw e;
  }
}

type ConfirmData = {
  status: "confirmed" | "cancelled" | "expired";
  kind: OperationKind;
  result?: Record<string, unknown>;
  replayed: boolean;
};

/** Confirms through the existing database operation (single-use, idempotent, re-validated). */
async function confirmOutcome(
  store: MuyiwaStore,
  operationId: string,
  lang: Lang,
  preview: Record<string, unknown>,
  progress: ProgressSink = NO_PROGRESS,
  kind: OperationKind | null = null,
): Promise<Outcome> {
  const out = (type: AssistantData["type"], text: string, extra: Partial<AssistantData> = {}, final?: FinalStage): Outcome => ({
    text,
    data: { type, language: lang, draft: null, operation_id: operationId, ...extra },
    ...(final ? { final } : {}),
  });
  progress.emit("executing_action", kind ?? "operation");
  const { data, error } = await store.rpc<ConfirmData>("assistant_confirm_operation", { p_operation_id: operationId });
  if (error || !data) {
    // Nothing was recorded; the operation stays pending and can be retried safely.
    if (error?.hint === "operation_not_found") return out("error", t(lang, "no_longer_active"), {}, { stage: "failed", detail: "inactive" });
    return out("error", t(lang, "confirm_failed", { reason: error?.message ?? "Unknown error." }), {}, { stage: "failed", detail: "not_saved" });
  }
  if (data.status === "expired") return out("info", t(lang, "expired"), {}, { stage: "failed", detail: "expired" });
  if (data.status !== "confirmed" || !data.result) return out("info", t(lang, "no_longer_active"), {}, { stage: "failed", detail: "inactive" });

  const r = data.result as Record<string, string | number | null>;
  let text: string;
  switch (data.kind) {
    case "sale":
      text = t(lang, "confirmed_sale", {
        ref: String(r.reference_number),
        total: formatKobo(Number(r.total_amount_kobo)),
        owed: Number(r.outstanding_kobo) > 0 ? formatKobo(Number(r.outstanding_kobo)) : "",
        who: String(r.customer_name ?? ""),
      });
      break;
    case "repayment":
      text = t(lang, "confirmed_repayment", {
        amount: formatKobo(Number(r.amount_kobo)),
        ref: String(r.reference_number),
        sale: String(r.transaction_reference),
        left: formatKobo(Number(r.sale_outstanding_kobo)),
        total: formatKobo(Number(r.customer_outstanding_kobo)),
        who: String(preview.customer_name ?? ""),
      });
      break;
    case "expense":
      text = t(lang, "confirmed_expense", { ref: String(r.reference_number), amount: formatKobo(Number(r.amount_kobo)) });
      break;
    case "stock":
      text = t(lang, "confirmed_stock", { name: String(r.product_name), after: qtyText(r.quantity_after, r.unit ?? preview.unit) });
      break;
    case "void":
      text = t(lang, "confirmed_void", {
        what: t(lang, "void_what", { kind: String(r.record_kind ?? preview.record_kind ?? "expense") }),
        ref: String(r.reference_number ?? ""),
        detail: [formatKobo(Number(r.amount_kobo ?? 0)), r.label ? String(r.label) : "", r.customer_name ? String(r.customer_name) : ""].filter(Boolean).join(" · "),
      });
      break;
    default:
      text = t(lang, "confirmed_customer", { name: String(r.name) });
  }
  if (data.replayed) text = `${t(lang, "already_done")} ${text}`;
  return out("result", text, { card: { type: "result", kind: data.kind, result: data.result } });
}

export async function handleDecision(
  store: MuyiwaStore,
  req: Extract<MuyiwaRequest, { action: "confirm" | "cancel" }>,
  opts: { log?: (m: Metric) => void } = {},
): Promise<MuyiwaResponse> {
  const conversationId = await store.ensureConversation(req.conversation_id);
  const turnId = req.client_turn_id;
  if (turnId) {
    const claim = await store.claimTurn(turnId, conversationId, "decision");
    if (claim.state === "completed") return replay(store, conversationId, claim.response);
    if (claim.state === "processing") throw new RequestError(409, "That is still being saved.");
  }
  const progress = turnId ? new TurnProgress(store, turnId) : NO_PROGRESS;
  try {
    const recent = await store.recentMessages(conversationId, 40);
    const proposal = [...recent].reverse().find((m) => m.structured_data?.operation_id === req.operation_id);
    const lang: Lang = proposal?.structured_data?.language ?? "en";
    const card = proposal?.structured_data?.card;
    const preview = card?.type === "proposal" ? card.preview : {};
    const kind = card?.type === "proposal" ? card.kind : null;

    const o =
      req.action === "cancel"
        ? await cancelOutcome(store, req.operation_id, lang, progress)
        : await confirmOutcome(store, req.operation_id, lang, preview, progress, kind);
    const msg = await store.addAssistantMessage(conversationId, o.text, o.data);
    const final = finalStage(o);
    await progress.flush();
    if (turnId) await store.completeTurn(turnId, "completed", turnRecord(conversationId, [msg]), final);
    opts.log?.({ evt: "muyiwa_decision", action: req.action, outcome: o.data.type, stage: final.stage });
    return { conversation_id: conversationId, messages: [msg] };
  } catch (e) {
    await progress.flush();
    if (turnId) await store.completeTurn(turnId, "failed", null).catch(() => {});
    throw e;
  }
}


// ── Agent task control (Prototype 1.2) ───────────────────────────────────
const RESUME_WORDS = /^(resume|continue|carry on|go on|continue the (analysis|task)|resume the (analysis|task))[.!]*$/i;
const PAUSE_WORDS = /^(pause|hold on|wait|pause (that|it|the (analysis|task)))[.!]*$/i;
const STOP_TASK_WORDS = /^(cancel|stop|forget|drop) (that|it|this|the (analysis|task))[.!]*$/i;

/** The analysis a stored task describes, rebuilt through the same validator as a fresh model answer. */
function specOf(task: AgentTaskRow) {
  return validateAnalysis({ kind: task.kind, ...task.params });
}

/**
 * Typed "resume" / "pause" / "cancel that" apply only when the trader has an unfinished task and no
 * confirmation is waiting (a bare "cancel" with a pending proposal is already handled above).
 * Pausing or cancelling touches only the task; nothing in the records is ever rolled back.
 */
async function taskControlFromWords(
  store: MuyiwaStore,
  provider: IntentProvider,
  state: TurnState,
  text: string,
  metric: Metric,
): Promise<Outcome | null> {
  const word = text.trim();
  const kind = RESUME_WORDS.test(word) ? "resume" : PAUSE_WORDS.test(word) ? "pause" : STOP_TASK_WORDS.test(word) ? "cancel" : null;
  if (!kind || state.pending || state.draft) return null;
  const active = await store.activeAgentTasks();
  if (active.length === 0) return kind === "resume" ? { text: agentText("nothing_to_resume", state.lang), data: { type: "info", language: state.lang, draft: null } } : null;
  const lang = state.lang;
  const info = (m: string): Outcome => ({ text: m, data: { type: "info", language: lang, draft: null } });
  if (kind === "resume") {
    const paused = active.find((a) => a.status === "paused");
    if (!paused) return null;
    metric.path = "task_resume";
    return resumeOutcome(store, provider, paused, lang, NO_PROGRESS);
  }
  const target = active[0];
  const r = await store.rpc<{ applied: boolean }>("agent_task_control", { p_task_id: target.id, p_action: kind });
  metric.path = `task_${kind}`;
  if (r.error || !r.data?.applied) return info(agentText("nothing_to_stop", lang));
  return kind === "pause" ? info(agentText("paused", lang)) : { ...info(agentText("cancelled", lang)), final: { stage: "cancelled" } };
}

async function resumeOutcome(store: MuyiwaStore, provider: IntentProvider | null, task: AgentTaskRow, lang: Lang, progress: ProgressSink): Promise<Outcome> {
  const spec = specOf(task);
  if (!spec) return { text: agentText("failed", lang), data: { type: "error", language: lang, draft: null }, final: { stage: "failed", detail: "task_invalid" } };
  if (task.status === "paused") {
    const r = await store.rpc<{ applied: boolean }>("agent_task_control", { p_task_id: task.id, p_action: "resume" });
    if (r.error || !r.data?.applied) return { text: agentText("busy", lang), data: { type: "info", language: lang, draft: null } };
  }
  return runAnalysis(
    { store, provider, progress, today: lagosToday(new Date()), conversationId: task.conversation_id ?? "", lang, request: task.request, taskKey: task.client_task_id },
    spec,
  );
}

/** Resume a paused or interrupted task (a button in the app). The result is added to the task's conversation. */
export async function handleResumeTask(
  store: MuyiwaStore,
  provider: IntentProvider,
  req: Extract<MuyiwaRequest, { action: "resume_task" }>,
  opts: TurnOptions = {},
): Promise<MuyiwaResponse> {
  const task = await store.agentTask(req.task_id);
  if (!task || !task.conversation_id) throw new RequestError(404, "Task not found.");
  if (task.status === "completed" || task.status === "failed" || task.status === "cancelled") throw new RequestError(409, "That task has already finished.");
  const recent = await store.recentMessages(task.conversation_id, 20);
  const lang: Lang = [...recent].reverse().find((m) => m.role === "assistant" && m.structured_data?.language)?.structured_data?.language ?? "en";
  const o = await resumeOutcome(store, provider, task, lang, NO_PROGRESS);
  const msg = await store.addAssistantMessage(task.conversation_id, o.text, o.data);
  opts.log?.({ evt: "muyiwa_task_resume", outcome: o.data.type, stage: finalStage(o).stage });
  return { conversation_id: task.conversation_id, messages: [msg] };
}
