// Shared types for Muyiwa (Edge Function + tests). No runtime imports.
import type { AnalysisSpec } from "./agent/analysis.ts";
import type { ReportDefinition } from "./analytics/types.ts";
import type { RouteInfo } from "./providers/contracts.ts";

export type Lang = "en" | "pcm" | "yo";
export type DetectedLang = Lang | "mixed";

export const INTENTS = [
  "record_sale",
  "record_expense",
  "record_repayment",
  "create_customer",
  "customer_balance",
  "customer_history",
  "sales_history",
  "expense_history",
  "repayment_history",
  "daily_summary",
  "weekly_summary",
  "outstanding_debt",
  "analyze", // multi-step analysis over the trader's records (see agent/analysis.ts)
  "search_customers",
  "stock_check", // how much of a product (or all products) is in stock; low-stock items
  "stock_update", // stock came in / went out / a count ("I received 10 bags of rice") — prepared, then confirmed
  "debt_reminder", // draft a polite reminder for a customer who owes (the trader sends it themselves)
  "void_record", // remove a saved sale / expense / repayment (a reversal: the row stays in history, marked removed)
  "navigate", // open a page of the app (destination below)
  "screen", // act on what is on screen now: scroll, tap a named item, go back, read the page (done in the browser)
  "confirm", // explicit yes to the pending proposal (checked again by code)
  "continue", // the message only answers Muyiwa's previous question
  "cancel",
  "greeting",
  "help",
  "general", // a general question/request not about this shop's records (answered in `answer`)
  "unsupported", // an app action Muyiwa can't do, or anything unsafe / about other people's data
] as const;
export type Intent = (typeof INTENTS)[number];

/** Pages Muyiwa may open. The server maps each key to a fixed path; the model never supplies a URL. */
export const DESTINATIONS = [
  "assistant",
  "records",
  "sales_records",
  "expense_records",
  "repayment_records",
  "customers",
  "summary",
  "customer", // one customer's page; resolved against the trader's own customers
] as const;
export type Destination = (typeof DESTINATIONS)[number];
export type Navigation = { destination: Destination; path: string };

export const AUDIO_STATUSES = ["clear", "unclear", "no_speech"] as const;
export type AudioStatus = (typeof AUDIO_STATUSES)[number];

export const EXPENSE_CATEGORIES = ["stock_purchase", "transport", "rent", "electricity", "staff", "packaging", "other"] as const;
export type ExpenseCategory = (typeof EXPENSE_CATEGORIES)[number];
export const PAYMENT_STATES = ["full", "none", "partial", "unknown"] as const;
export type PaymentState = (typeof PAYMENT_STATES)[number];

/** An amount as the trader said it. `text` is the trader's own words; `naira` is the model's reading. */
export type MoneyMention = { naira: number | null; text: string | null };

export type ExtractedItem = {
  description: string;
  quantity: number | null;
  unit: string | null;
  unit_price: MoneyMention | null;
};

/** Validated model output. Untrusted until the planner and database check it. */
export type Extraction = {
  language: DetectedLang;
  intent: Intent;
  customer_name: string | null;
  customer_phone: string | null;
  items: ExtractedItem[];
  total_amount: MoneyMention | null;
  amount_paid: MoneyMention | null;
  payment: PaymentState;
  amount: MoneyMention | null; // expense or repayment amount
  expense_category: ExpenseCategory | null;
  expense_description: string | null;
  sale_reference: string | null;
  destination: Destination | null;
  /**
   * Only for intent "general": the model's short answer, in the reply language.
   * Never a figure about this trader's business (those come only from the database).
   */
  answer?: string | null;
  /** Only for intent "analyze": which analysis, over which preset period (validated against fixed lists). */
  analysis?: AnalysisSpec | null;
  /** Only for intent "general": the question needs current information the model cannot know (prices, news, rates, weather). */
  live?: boolean;
  /** Only for intent "stock_update": stock came in (add), went out (remove) or was counted (set). The product is items[0]. */
  stock_mode?: StockMode | null;
  /** Only for intent "void_record": which kind of saved record the trader means (null = not said). */
  record_kind?: RecordKind | null;
  /** Only for intent "screen": what to do on the current page, and (for tap) the words on the thing to tap. */
  screen_action?: ScreenAction | null;
  screen_target?: string | null;
};
export const SCREEN_ACTIONS = ["scroll_down", "scroll_up", "scroll_top", "scroll_bottom", "tap", "back", "read"] as const;
export type ScreenAction = (typeof SCREEN_ACTIONS)[number];
export const RECORD_KINDS = ["sale", "expense", "repayment"] as const;
export type RecordKind = (typeof RECORD_KINDS)[number];
export const STOCK_MODES = ["add", "remove", "set"] as const;
export type StockMode = (typeof STOCK_MODES)[number];

/** Validated output of the single audio inference: transcript + the same extraction. */
export type VoiceInterpretation = { transcript: string; audio_status: AudioStatus; extraction: Extraction };

export type ChoiceOption = { label: string; value: string };
export type AwaitingField = "customer" | "new_customer" | "sale" | "total" | "amount_paid" | "amount" | "customer_name" | "product";

/** A partially understood request, carried between turns in the assistant message. */
export type Draft = {
  intent: Intent;
  language: Lang;
  extraction: Extraction;
  resolved: {
    customer_id?: string;
    customer_name?: string;
    new_customer_name?: string;
    transaction_id?: string;
  };
  awaiting: { field: AwaitingField; options?: ChoiceOption[] } | null;
};

// ── Cards shown in the chat (data always from the database) ─────────────
export type Card =
  | { type: "balance"; customer_name: string; outstanding_kobo: number; open_sales_count: number; total_sales_kobo: number; repaid_kobo: number }
  | { type: "summary"; period: "today" | "week"; from: string; to: string; sales_revenue_kobo: number; cash_received_kobo: number; credit_given_kobo: number; expenses_kobo: number; sales_count: number; outstanding_debt_kobo: number }
  | { type: "debtors"; total_kobo: number; rows: { name: string; outstanding_kobo: number }[] }
  | { type: "history"; title: string; rows: { reference: string; date: string; label: string; amount_kobo: number; outstanding_kobo: number | null; status: string }[] }
  | { type: "customers"; rows: { name: string; phone_number: string | null; outstanding_kobo: number }[] }
  | { type: "analysis"; kind: AnalysisSpec["kind"]; task_id: string; period: { from: string; to: string }; compare: { from: string; to: string } | null; view: "overview" | "trend" | "products" | "customers" | "inventory" | "forecast"; notes: string[]; wording: "records" | "assisted"; general_reasoning: boolean; definition: ReportDefinition | null }
  | { type: "live"; sources: { title: string; url: string }[]; retrieved_at: string }
  | { type: "proposal"; operation_id: string; kind: OperationKind; preview: Record<string, unknown>; expires_at: string; notes: string[] }
  | { type: "result"; kind: OperationKind; result: Record<string, unknown> }
  | { type: "stock"; rows: { name: string; quantity: number | null; unit: string | null; low: boolean; low_stock_threshold: number | null }[]; low_count: number; recent: { product_name: string; delta: number; reason: string; created_at: string }[] }
  | { type: "reminder"; customer_name: string; phone_number: string | null; outstanding_kobo: number; message: string };

export type OperationKind = "sale" | "repayment" | "expense" | "customer" | "stock" | "void";
export type MessageType = "answer" | "clarification" | "proposal" | "result" | "error" | "info";

/** Stored in assistant_messages.structured_data */
export type AssistantData = {
  type: MessageType;
  language: Lang;
  card?: Card;
  draft?: Draft | null;
  quick_replies?: string[];
  operation_id?: string;
  navigate?: Navigation; // set only by the server from the DESTINATIONS allowlist
  /** A gesture for the browser to perform on the current page (validated enum + short visible-text target). */
  screen?: { action: ScreenAction; target: string | null };
  /** What Muyiwa says aloud when it differs from the text (e.g. a summary card's numbers). null = never spoken. */
  speech?: string | null;
  /**
   * How `language` (the RESPONSE language) was chosen this turn: what the message itself was in, and
   * whether the conversation language changed (explicit request / first message / auto-switch).
   */
  language_state?: { utterance: string; switched: "explicit" | "initial" | "auto" | null; unsupported_request?: string };
  /** The trader's message before this reply was transcribed by NaijaLLM: the app must show its attribution. */
  transcribed_by?: "naijallm";
  /** Set when the trader's words were a voice-output command ("stop", "repeat that", …). */
  voice?: VoiceCommandData;
  /** A general-knowledge answer written by the model: not from the trader's records (the app says so). */
  general?: true;
  /** Which AI service understood this turn, when it was not the usual one (the app shows a small "backup" note). */
  served_by?: { provider: string; degraded: boolean; transcribed_by?: "groq_whisper" };
  /** How the turn was understood: instantly by rules (no AI call), or by the AI model. */
  path?: "fast" | "ai";
  /** The trader changed an unsaved proposal ("change the quantity to five"); the previous card was replaced. */
  amended?: true;
  /** Contextual follow-ups worth offering after this reply (tappable; each is sent as a normal message). */
  suggestions?: string[];
  /** The trader's own clear instruction ("record it", "Juwon paid 5k") authorised this write: it was saved without a button tap (database-confirmed). */
  autosaved?: true;
  /** A write was attempted for an explicit instruction but the database did not confirm it: the card below stays actionable (Retry). */
  save_failed?: true;
  /** A Buyer–Seller Interpreter turn (never a financial record). */
  interp?: Interpretation;
  /** Notes the trader asked Muyiwa to remember, as they were stored (not financial facts). */
  memory?: { kind: "saved" | "recalled" | "digest"; items: { subject: string | null; body: string; at?: string }[] };
};

export type InterpLang = "en" | "yo";
/** One translated turn. `original` is what was heard/typed, `translation` what the other person reads and hears. */
export type Interpretation = {
  from: InterpLang;
  to: InterpLang;
  original: string;
  translation: string;
  /** How sure the model was that it heard `original` correctly (model estimate, not a measurement). */
  confidence: "high" | "medium" | "low";
  /** The speaker's language was set by the trader (en_yo / yo_en) or detected (auto). */
  direction: "en_yo" | "yo_en" | "auto";
  /** Typed by hand or corrected by the trader after hearing it wrong. */
  corrected?: true;
  /** The earlier translation this one replaces (the app hides the replaced one). */
  supersedes?: string;
  source: "voice" | "text";
};

export type VoiceCommand = "stop" | "repeat" | "slower" | "mute" | "unmute";
export type VoiceCommandData = { command: VoiceCommand; target?: string | null };

export type StoredMessage = {
  id: string;
  role: "user" | "assistant" | "system";
  content: string;
  structured_data: AssistantData | null;
  created_at: string;
};

export type RpcError = { code?: string; message: string; hint?: string | null };
export type RpcResult<T> = { data: T | null; error: RpcError | null };

export type CustomerRow = {
  customer_id: string;
  name: string;
  phone_number: string | null;
  outstanding_kobo: number;
  open_sales_count: number;
};

export type HistoryRow = {
  kind: "sale" | "repayment" | "expense";
  id: string;
  reference_number: string;
  occurred_on: string;
  created_at: string;
  customer_id: string | null;
  customer_name: string | null;
  description: string | null;
  category: string | null;
  amount_kobo: number;
  amount_paid_kobo: number | null;
  outstanding_kobo: number | null;
  payment_status: string | null;
  status: string;
  related_reference: string | null;
};

/** Everything Muyiwa may do with data — always scoped to the signed-in user and their business. */
export interface MuyiwaStore {
  readonly businessId: string;
  readonly userId: string;
  ensureConversation(conversationId: string | null, mode?: "assistant" | "interpreter"): Promise<string>;
  addUserMessage(conversationId: string, text: string): Promise<StoredMessage>;
  addAssistantMessage(conversationId: string, text: string, data: AssistantData): Promise<StoredMessage>;
  recentMessages(conversationId: string, limit: number): Promise<StoredMessage[]>;
  countRecentUserMessages(seconds: number): Promise<number>;
  rpc<T>(fn: AllowedRpc, args: Record<string, unknown>): Promise<RpcResult<T>>;
  /** Idempotency for one user turn (see migration 7). */
  claimTurn(clientTurnId: string, conversationId: string, kind: TurnKind): Promise<TurnClaim>;
  completeTurn(clientTurnId: string, status: "completed" | "failed", response: TurnRecord | null, final?: FinalStage): Promise<void>;
  /** Appends one progress event to the caller's in-flight turn (migration 9). */
  reportProgress(clientTurnId: string, stage: ProgressStage, detail: string | null, lang: Lang | null): Promise<void>;
  /** An assistant message the caller can read (RLS), for speech. null if not found. */
  speakableMessage(messageId: string): Promise<StoredMessage | null>;
  messagesByIds(conversationId: string, ids: string[]): Promise<StoredMessage[]>;
  /** The caller's preferences (migration 10), or null when absent or not yet migrated. Never throws. */
  preferences(): Promise<{ assistant_name: string; reply_language: "auto" | Lang; auto_save?: boolean } | null>;
  /** The newest unexpired pending operation in this conversation (any position), or null. */
  latestPending?(conversationId: string): Promise<{ operationId: string; kind: OperationKind; preview: Record<string, unknown> } | null>;
  /** Stores a note the trader asked to be remembered (migration 17). Returns false when it could not be saved. */
  addMemory?(conversationId: string, subject: string | null, body: string): Promise<boolean>;
  /** The caller's own notes, newest first, optionally about one name. Empty when migration 17 is missing. */
  memories?(subject: string | null, limit: number): Promise<{ subject: string | null; body: string; at: string }[]>;
  /** Short digests of the caller's earlier assistant conversations (not this one). */
  conversationDigests?(excludeConversationId: string, limit: number): Promise<{ title: string | null; updated_at: string; saved_count: number; customers: string[] }[]>;
  /** Language of the caller's most recent assistant reply outside this conversation (their preference), or null. */
  lastReplyLanguage(excludeConversationId: string): Promise<Lang | null>;
  /** The conversation an earlier attempt of this turn used (own turns only), or null. */
  turnConversation(clientTurnId: string): Promise<string | null>;
  /** One of the caller's agent tasks (migration 13), or null. */
  agentTask(taskId: string): Promise<AgentTaskRow | null>;
  /** The caller's tasks that are not finished, newest first (at most 5). */
  activeAgentTasks(): Promise<AgentTaskRow[]>;
  /** The business's display name (for reminder drafts). Optional: test stores may omit it. */
  businessName?(): Promise<string | null>;
}

export type AgentTaskRow = {
  id: string;
  /** Phase 2 compare-and-set token for changing the task's instructions (absent before migration 15). */
  instruction_version?: number;
  client_task_id: string;
  conversation_id: string | null;
  kind: string;
  params: Record<string, unknown>;
  request: string;
  status: string;
};

export type TurnKind = "voice" | "text" | "decision";
/** Task lifecycle (migration 9). Final stages are set only when a turn completes. */
export const TASK_STAGES = [
  "received", "interpreting", "understood", "retrieving_data", "resolving_entities",
  "preparing_action", "awaiting_confirmation", "executing_action", "completed", "failed", "cancelled",
] as const;
export type TaskStage = (typeof TASK_STAGES)[number];
export type ProgressStage = "interpreting" | "understood" | "retrieving_data" | "resolving_entities" | "preparing_action" | "executing_action";
export type FinalStage = { stage: "completed" | "failed" | "cancelled" | "awaiting_confirmation"; detail?: string | null };

export type TurnRecord = { conversation_id: string; message_ids: string[]; navigate?: Navigation | null };
export type TurnClaim = { state: "new" | "retry" | "processing" | "completed"; response: TurnRecord | null; recent_count: number };

/** The complete list of database functions Muyiwa can reach. Nothing else, and never SQL. */
export const ALLOWED_RPCS = [
  "get_customer_balances",
  "get_customer_balance",
  "get_transaction_history",
  "get_business_financial_summary",
  "assistant_prepare_operation",
  "assistant_confirm_operation",
  "assistant_cancel_operation",
  // Read-only analytics (migration 12) and agent tasks (migration 13). Nothing here writes money.
  "analytics_overview",
  "analytics_timeseries",
  "analytics_products",
  "analytics_customers",
  "analytics_inventory",
  "agent_task_start",
  "agent_task_checkpoint",
  "agent_task_finish",
  "agent_task_control",
  "agent_task_claim",
  // Prototype 1.3/1.4 (migration 16): redirect a running analysis; read-only stock overview.
  "agent_task_redirect",
  "get_stock_overview",
] as const;
export type AllowedRpc = (typeof ALLOWED_RPCS)[number];

export type PendingSummary = { kind: OperationKind; summary: string };
export type AudioInput = { mimeType: string; base64: string; durationMs: number };

export type ProviderRequest = {
  /** Typed text, or null when the trader spoke (then `audio` is set). */
  message: string | null;
  audio?: AudioInput;
  pending?: PendingSummary | null;
  history: { role: "trader" | "muyiwa"; text: string }[];
  draft: Draft | null;
  today: string;
  /** Voice only: also identify the spoken language variety (speech routing is on). */
  identifyLanguage?: boolean;
  /** Typed `message` is really a speech transcript from a specialist STT model (pass 2 of a routed voice turn). */
  transcriptSource?: "specialist";
  /** The language Muyiwa is replying in (for a general `answer`). */
  replyLanguage?: Lang;
  /** A task that is running or waiting for this trader right now (so the model can set `relation`). */
  activeTask?: { kind: string; period: string } | null;
  /** What the conversation is about right now (last customer, last proposal), so "he", "that" and "another one" resolve. */
  focus?: ConversationFocus | null;
  /** Aborted when the trader interrupts: providers stop work and nothing is stored. */
  signal?: AbortSignal;
};

/** Short-term conversational context, derived only from stored messages and database cards (never from the model). */
export type ConversationFocus = {
  customer: string | null;
  /** The last thing recorded or proposed, for "add another one" / "change that quantity". */
  last: { kind: OperationKind; summary: string; status: "proposed" | "saved" } | null;
};
export type ProviderFailure = "timeout" | "rate_limited" | "unavailable" | "malformed" | "not_configured" | "cancelled";
export type ProviderResult =
  | { ok: true; raw: unknown; usage?: { inputTokens?: number; outputTokens?: number; audioTokens?: number } }
  | { ok: false; error: ProviderFailure; detail?: string };

export type NarrateRequest = { language: Lang; question: string; kind: string; facts: unknown; signal?: AbortSignal };
export type NarrateResult =
  | { ok: true; text: string; usage?: { inputTokens?: number; outputTokens?: number } }
  | { ok: false; error: ProviderFailure; detail?: string };

export type SearchRequest = { language: Lang; question: string; signal?: AbortSignal };
export type SearchResult =
  | { ok: true; text: string; sources: { title: string; url: string }[]; usage?: { inputTokens?: number; outputTokens?: number } }
  | { ok: false; error: ProviderFailure; detail?: string };

export interface IntentProvider {
  readonly name: string;
  readonly model: string;
  extract(req: ProviderRequest): Promise<ProviderResult>;
  /** Optional: words an explanation of FACTS. Its numbers are checked by code; it never supplies any. */
  narrate?(req: NarrateRequest): Promise<NarrateResult>;
  /** Optional: one Buyer–Seller Interpreter turn (typed or spoken). Translation only; never touches records. */
  interpret?(req: import("./interpreter.ts").InterpretInput): Promise<import("./interpreter.ts").InterpretResult>;
  /** Optional: current information from a search-grounded model call. Only used when live information is enabled. */
  search?(req: SearchRequest): Promise<SearchResult>;
  /** Set by the provider router: which provider answered the last call and whether it was a fallback. */
  readonly lastRoute?: RouteInfo | null;
}
