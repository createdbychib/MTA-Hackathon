// The structured-output contract with the model, and a strict validator for it.
import {
  AUDIO_STATUSES,
  DESTINATIONS,
  EXPENSE_CATEGORIES,
  INTENTS,
  PAYMENT_STATES,
  RECORD_KINDS,
  SCREEN_ACTIONS,
  STOCK_MODES,
  type DetectedLang,
  type Extraction,
  type ExtractedItem,
  type MoneyMention,
  type VoiceInterpretation,
} from "./types.ts";
import { ANALYSIS_KINDS, COMPARE_MODES, PERIOD_PRESETS, TASK_RELATIONS, validateAnalysis } from "./agent/analysis.ts";
import { LANGUAGE_ID_JSON_SCHEMA } from "./speech/language-detector.ts";

const nullable = (schema: Record<string, unknown>) => ({ anyOf: [schema, { type: "null" }] });
const money = nullable({
  type: "object",
  properties: {
    naira: { anyOf: [{ type: "number" }, { type: "null" }], description: "Amount in naira as a number, or null if unsure" },
    text: { anyOf: [{ type: "string" }, { type: "null" }], description: "The trader's exact words for this amount" },
  },
  required: ["naira", "text"],
});

/** JSON Schema sent to Gemini as responseJsonSchema. */
export const EXTRACTION_JSON_SCHEMA = {
  type: "object",
  properties: {
    language: { type: "string", enum: ["en", "pcm", "yo", "mixed"] },
    intent: { type: "string", enum: [...INTENTS] },
    customer_name: nullable({ type: "string" }),
    customer_phone: nullable({ type: "string" }),
    items: {
      type: "array",
      items: {
        type: "object",
        properties: {
          description: { type: "string" },
          quantity: nullable({ type: "number" }),
          unit: nullable({ type: "string" }),
          unit_price: money,
        },
        required: ["description", "quantity", "unit", "unit_price"],
      },
    },
    total_amount: money,
    amount_paid: money,
    payment: { type: "string", enum: [...PAYMENT_STATES] },
    amount: money,
    expense_category: nullable({ type: "string", enum: [...EXPENSE_CATEGORIES] }),
    expense_description: nullable({ type: "string" }),
    sale_reference: nullable({ type: "string" }),
    destination: nullable({ type: "string", enum: [...DESTINATIONS] }),
    stock_mode: nullable({ type: "string", enum: [...STOCK_MODES] }),
    record_kind: nullable({ type: "string", enum: [...RECORD_KINDS], description: "Only for intent void_record: sale, expense or repayment (null if not said)" }),
    screen_action: nullable({ type: "string", enum: [...SCREEN_ACTIONS], description: "Only for intent screen" }),
    screen_target: nullable({ type: "string", description: "Only for intent screen + tap: the words written on the item to tap, as the trader said them" }),
    answer: nullable({ type: "string", description: "Only for intent general: a short answer in the reply language" }),
    live: { type: "boolean", description: "Only for intent general: true when the answer needs current information (today's prices, exchange rate, news, weather, fuel price, latest rules)" },
    analysis: nullable({
      type: "object",
      description: "Only for intent analyze, else null",
      properties: {
        kind: { type: "string", enum: [...ANALYSIS_KINDS] },
        period: { type: "string", enum: [...PERIOD_PRESETS] },
        compare: nullable({ type: "string", enum: [...COMPARE_MODES] }),
        horizon: nullable({ type: "number" }),
        product: nullable({ type: "string" }),
        topic: nullable({ type: "string" }),
        relation: { type: "string", enum: [...TASK_RELATIONS] },
      },
      required: ["kind", "period", "compare", "horizon", "product", "topic", "relation"],
    }),
  },
  required: [
    "language", "intent", "customer_name", "customer_phone", "items", "total_amount", "amount_paid",
    "payment", "amount", "expense_category", "expense_description", "sale_reference", "destination", "answer", "live", "analysis",
  ],
} as const;

/**
 * Schema for one spoken turn: the transcript and the interpretation come back
 * together from a single model call (transcript first, so it is written before
 * the fields that depend on it).
 */
export const VOICE_JSON_SCHEMA = {
  type: "object",
  properties: {
    transcript: { type: "string", description: "What the trader said, cleaned of fillers, in their own language" },
    audio_status: { type: "string", enum: [...AUDIO_STATUSES] },
    ...EXTRACTION_JSON_SCHEMA.properties,
  },
  required: ["transcript", "audio_status", ...EXTRACTION_JSON_SCHEMA.required],
} as const;

/** VOICE_JSON_SCHEMA plus the language-identification block used by speech routing. */
export const VOICE_ROUTED_JSON_SCHEMA = {
  type: "object",
  properties: { ...VOICE_JSON_SCHEMA.properties, speech: LANGUAGE_ID_JSON_SCHEMA },
  required: [...VOICE_JSON_SCHEMA.required, "speech"],
} as const;

export class ExtractionError extends Error {}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

function str(v: unknown, field: string, max: number): string | null {
  if (v === null || v === undefined) return null;
  if (typeof v !== "string") throw new ExtractionError(`${field} must be a string`);
  const t = v.replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim();
  if (!t) return null;
  if (t.length > max) throw new ExtractionError(`${field} too long`);
  return t;
}

function num(v: unknown, field: string, min: number, max: number): number | null {
  if (v === null || v === undefined) return null;
  if (typeof v !== "number" || !Number.isFinite(v) || v < min || v > max) throw new ExtractionError(`${field} out of range`);
  return v;
}

function oneOf<T extends string>(v: unknown, allowed: readonly T[], field: string): T {
  if (typeof v !== "string" || !allowed.includes(v as T)) throw new ExtractionError(`${field} not allowed`);
  return v as T;
}

function moneyMention(v: unknown, field: string): MoneyMention | null {
  if (v === null || v === undefined) return null;
  if (!isObj(v)) throw new ExtractionError(`${field} must be an object`);
  const m = { naira: num(v.naira, `${field}.naira`, 0, 10_000_000_000), text: str(v.text, `${field}.text`, 80) };
  return m.naira === null && m.text === null ? null : m;
}

/**
 * Validates untrusted model output. Unknown keys are dropped; wrong types,
 * unknown intents/categories and oversized values are rejected outright.
 */
export function validateExtraction(raw: unknown): Extraction {
  if (!isObj(raw)) throw new ExtractionError("not an object");
  const itemsRaw = raw.items ?? [];
  if (!Array.isArray(itemsRaw) || itemsRaw.length > 20) throw new ExtractionError("items must be an array of ≤ 20");
  const items: ExtractedItem[] = itemsRaw.map((it, i) => {
    if (!isObj(it)) throw new ExtractionError(`items[${i}] must be an object`);
    const description = str(it.description, `items[${i}].description`, 120);
    if (!description) throw new ExtractionError(`items[${i}].description required`);
    const quantity = num(it.quantity, `items[${i}].quantity`, 0, 1_000_000);
    return {
      description,
      quantity: quantity === 0 ? null : quantity,
      unit: str(it.unit, `items[${i}].unit`, 30),
      unit_price: moneyMention(it.unit_price, `items[${i}].unit_price`),
    };
  });
  const category = raw.expense_category;
  const intent = oneOf(raw.intent, INTENTS, "intent");
  return {
    language: oneOf<DetectedLang>(raw.language ?? "en", ["en", "pcm", "yo", "mixed"], "language"),
    intent,
    customer_name: str(raw.customer_name, "customer_name", 120),
    customer_phone: str(raw.customer_phone, "customer_phone", 20),
    items,
    total_amount: moneyMention(raw.total_amount, "total_amount"),
    amount_paid: moneyMention(raw.amount_paid, "amount_paid"),
    payment: oneOf(raw.payment ?? "unknown", PAYMENT_STATES, "payment"),
    amount: moneyMention(raw.amount, "amount"),
    expense_category: category === null || category === undefined ? null : oneOf(category, EXPENSE_CATEGORIES, "expense_category"),
    expense_description: str(raw.expense_description, "expense_description", 200),
    sale_reference: str(raw.sale_reference, "sale_reference", 20),
    destination:
      raw.destination === null || raw.destination === undefined ? null : oneOf(raw.destination, DESTINATIONS, "destination"),
    // Kept only where it belongs: an answer on a record/lookup intent is ignored.
    answer: intent === "general" ? str(raw.answer, "answer", MAX_ANSWER_CHARS) : null,
    live: intent === "general" && raw.live === true,
    analysis: intent === "analyze" ? validateAnalysis(raw.analysis) : null,
    stock_mode: intent === "stock_update" && typeof raw.stock_mode === "string" ? oneOf(raw.stock_mode, STOCK_MODES, "stock_mode") : null,
    record_kind: intent === "void_record" && typeof raw.record_kind === "string" ? oneOf(raw.record_kind, RECORD_KINDS, "record_kind") : null,
    screen_action: intent === "screen" && typeof raw.screen_action === "string" ? oneOf(raw.screen_action, SCREEN_ACTIONS, "screen_action") : null,
    screen_target: intent === "screen" ? str(raw.screen_target, "screen_target", 80) : null,
  };
}

export const MAX_ANSWER_CHARS = 1100;

export const MAX_TRANSCRIPT_CHARS = 1000;

/** Validates the single audio inference. The transcript is untrusted text like any typed message. */
export function validateVoiceInterpretation(raw: unknown): VoiceInterpretation {
  if (!isObj(raw)) throw new ExtractionError("not an object");
  const audioStatus = oneOf(raw.audio_status ?? "clear", AUDIO_STATUSES, "audio_status");
  const transcript = str(raw.transcript ?? "", "transcript", MAX_TRANSCRIPT_CHARS) ?? "";
  return { transcript, audio_status: transcript ? audioStatus : "no_speech", extraction: validateExtraction(raw) };
}

export function emptyExtraction(intent: Extraction["intent"], language: DetectedLang = "en"): Extraction {
  return {
    language, intent, customer_name: null, customer_phone: null, items: [], total_amount: null, amount_paid: null,
    payment: "unknown", amount: null, expense_category: null, expense_description: null, sale_reference: null,
    destination: null, answer: null, live: false, analysis: null, stock_mode: null, record_kind: null, screen_action: null, screen_target: null,
  };
}

/** Fills a draft with whatever the follow-up message added (non-empty fields win). */
export function mergeExtraction(base: Extraction, update: Extraction): Extraction {
  return {
    ...base,
    customer_name: update.customer_name ?? base.customer_name,
    customer_phone: update.customer_phone ?? base.customer_phone,
    items: update.items.length ? update.items : base.items,
    total_amount: update.total_amount ?? base.total_amount,
    amount_paid: update.amount_paid ?? base.amount_paid,
    payment: update.payment !== "unknown" ? update.payment : base.payment,
    amount: update.amount ?? base.amount,
    expense_category: update.expense_category ?? base.expense_category,
    expense_description: update.expense_description ?? base.expense_description,
    sale_reference: update.sale_reference ?? base.sale_reference,
    destination: update.destination ?? base.destination,
    answer: update.answer ?? null,
    live: update.live ?? false,
    analysis: update.analysis ?? base.analysis ?? null,
    stock_mode: update.stock_mode ?? base.stock_mode ?? null,
    record_kind: update.record_kind ?? base.record_kind ?? null,
    screen_action: update.screen_action ?? null,
    screen_target: update.screen_target ?? null,
  };
}
