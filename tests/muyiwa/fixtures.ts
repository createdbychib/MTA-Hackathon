// Language test set. Each case pairs a trader message with the extraction a
// correct model should return (`expected`) and what MTA should then do (`outcome`).
//  - tests/muyiwa/pipeline.test.ts feeds `expected` through the real pipeline + database
//    (tests our code, not the model).
//  - scripts/muyiwa-eval.ts sends `message` to real Gemini and compares with `expected`
//    (tests the model). Yoruba/Pidgin wording should be reviewed by native speakers.
import type { Extraction, MoneyMention } from "../../supabase/functions/_shared/muyiwa/types.ts";

export type Expected = Partial<Extraction> & Pick<Extraction, "intent">;
export type OutcomeCheck =
  | { type: "proposal"; kind: "sale"; total_kobo: number; paid_kobo: number; outstanding_kobo: number; customer?: string | null }
  | { type: "proposal"; kind: "expense"; amount_kobo: number; category: string }
  | { type: "proposal"; kind: "repayment"; amount_kobo: number; after_kobo: number }
  | { type: "answer"; card: "balance" | "summary"; outstanding_kobo?: number }
  | { type: "clarification"; awaiting: string };

export type LanguageCase = { id: string; lang: "en" | "pcm" | "yo" | "mixed"; message: string; expected: Expected; outcome: OutcomeCheck; note?: string };

const m = (naira: number | null, text: string): MoneyMention => ({ naira, text });

export const LANGUAGE_CASES: LanguageCase[] = [
  // ── English ──────────────────────────────────────────────────────────
  {
    id: "en-cash-sale", lang: "en", message: "I sold rice for 20k cash.",
    expected: { intent: "record_sale", items: [{ description: "rice", quantity: null, unit: null, unit_price: null }], total_amount: m(20000, "20k"), payment: "full" },
    outcome: { type: "proposal", kind: "sale", total_kobo: 2_000_000, paid_kobo: 2_000_000, outstanding_kobo: 0, customer: null },
  },
  {
    id: "en-partial-sale", lang: "en", message: "Mama Tunde bought goods worth 50k but paid 20k.",
    expected: { intent: "record_sale", customer_name: "Mama Tunde", items: [{ description: "goods", quantity: null, unit: null, unit_price: null }], total_amount: m(50000, "50k"), amount_paid: m(20000, "20k"), payment: "partial" },
    outcome: { type: "proposal", kind: "sale", total_kobo: 5_000_000, paid_kobo: 2_000_000, outstanding_kobo: 3_000_000, customer: "Mama Tunde" },
  },
  {
    id: "en-repayment", lang: "en", message: "I received 10k from Mama Tunde.",
    expected: { intent: "record_repayment", customer_name: "Mama Tunde", amount: m(10000, "10k") },
    outcome: { type: "proposal", kind: "repayment", amount_kobo: 1_000_000, after_kobo: 2_000_000 },
  },
  {
    id: "en-balance", lang: "en", message: "How much does Mama Tunde owe me?",
    expected: { intent: "customer_balance", customer_name: "Mama Tunde" },
    outcome: { type: "answer", card: "balance", outstanding_kobo: 3_000_000 },
  },
  {
    id: "en-expense", lang: "en", message: "I spent 5k on transportation.",
    expected: { intent: "record_expense", amount: m(5000, "5k"), expense_category: "transport", expense_description: "transportation" },
    outcome: { type: "proposal", kind: "expense", amount_kobo: 500_000, category: "transport" },
  },
  {
    id: "en-spec-credit", lang: "en", message: "I sold two bags of rice to Mama Nkechi for 85 thousand. She paid 50 thousand.",
    expected: { intent: "record_sale", customer_name: "Mama Nkechi", items: [{ description: "rice", quantity: 2, unit: "bag", unit_price: null }], total_amount: m(85000, "85 thousand"), amount_paid: m(50000, "50 thousand"), payment: "partial" },
    outcome: { type: "clarification", awaiting: "new_customer" },
    note: "Mama Nkechi is not a customer yet, so Muyiwa must ask before creating her.",
  },
  {
    id: "en-missing-paid", lang: "en", message: "Mama Tunde bought goods worth 50k.",
    expected: { intent: "record_sale", customer_name: "Mama Tunde", items: [{ description: "goods", quantity: null, unit: null, unit_price: null }], total_amount: m(50000, "50k"), payment: "unknown" },
    outcome: { type: "clarification", awaiting: "amount_paid" },
  },
  {
    id: "en-missing-amount", lang: "en", message: "Mama Tunde bought rice on credit.",
    expected: { intent: "record_sale", customer_name: "Mama Tunde", items: [{ description: "rice", quantity: null, unit: null, unit_price: null }], payment: "none" },
    outcome: { type: "clarification", awaiting: "total" },
  },
  {
    id: "en-ambiguous-customer", lang: "en", message: "Record a credit sale of 10k for Oga.",
    expected: { intent: "record_sale", customer_name: "Oga", total_amount: m(10000, "10k"), payment: "none" },
    outcome: { type: "clarification", awaiting: "customer" },
  },
  // ── Nigerian Pidgin ──────────────────────────────────────────────────
  {
    id: "pcm-cash-sale", lang: "pcm", message: "I sell two bags of rice for 40k cash.",
    expected: { intent: "record_sale", language: "pcm", items: [{ description: "rice", quantity: 2, unit: "bag", unit_price: null }], total_amount: m(40000, "40k"), payment: "full" },
    outcome: { type: "proposal", kind: "sale", total_kobo: 4_000_000, paid_kobo: 4_000_000, outstanding_kobo: 0, customer: null },
  },
  {
    id: "pcm-partial-sale", lang: "pcm", message: "Mama Tunde buy goods for 50k, she don pay 20k.",
    expected: { intent: "record_sale", language: "pcm", customer_name: "Mama Tunde", items: [{ description: "goods", quantity: null, unit: null, unit_price: null }], total_amount: m(50000, "50k"), amount_paid: m(20000, "20k"), payment: "partial" },
    outcome: { type: "proposal", kind: "sale", total_kobo: 5_000_000, paid_kobo: 2_000_000, outstanding_kobo: 3_000_000, customer: "Mama Tunde" },
  },
  {
    id: "pcm-repayment-oga", lang: "pcm", message: "Oga bring 10k come pay from him debt.",
    expected: { intent: "record_repayment", language: "pcm", customer_name: "Oga", amount: m(10000, "10k") },
    outcome: { type: "clarification", awaiting: "customer" },
    note: "Two customers are called Oga …, so Muyiwa must ask which one.",
  },
  {
    id: "pcm-balance", lang: "pcm", message: "How much Mama Tunde still dey owe me?",
    expected: { intent: "customer_balance", language: "pcm", customer_name: "Mama Tunde" },
    outcome: { type: "answer", card: "balance", outstanding_kobo: 3_000_000 },
  },
  {
    id: "pcm-spec-credit", lang: "pcm", message: "Mama Nkechi buy two bags of rice for 85k. She don pay 50k.",
    expected: { intent: "record_sale", language: "pcm", customer_name: "Mama Nkechi", items: [{ description: "rice", quantity: 2, unit: "bag", unit_price: null }], total_amount: m(85000, "85k"), amount_paid: m(50000, "50k"), payment: "partial" },
    outcome: { type: "clarification", awaiting: "new_customer" },
  },
  {
    id: "pcm-expense", lang: "pcm", message: "I spend 3k buy fuel for generator today.",
    expected: { intent: "record_expense", language: "pcm", amount: m(3000, "3k"), expense_category: "electricity", expense_description: "fuel for generator" },
    outcome: { type: "proposal", kind: "expense", amount_kobo: 300_000, category: "electricity" },
  },
  // ── Yoruba (needs native-speaker review) ─────────────────────────────
  {
    id: "yo-cash-sale", lang: "yo", message: "Mo ta garri apo kan ni 15k, owo kash ni won san.",
    expected: { intent: "record_sale", language: "yo", items: [{ description: "garri", quantity: 1, unit: "bag", unit_price: null }], total_amount: m(15000, "15k"), payment: "full" },
    outcome: { type: "proposal", kind: "sale", total_kobo: 1_500_000, paid_kobo: 1_500_000, outstanding_kobo: 0, customer: null },
  },
  {
    id: "yo-credit-sale", lang: "yo", message: "Iya Bisi ra epo pupa ni 12k, ko tii san nkankan.",
    expected: { intent: "record_sale", language: "yo", customer_name: "Iya Bisi", items: [{ description: "epo pupa", quantity: null, unit: null, unit_price: null }], total_amount: m(12000, "12k"), payment: "none" },
    outcome: { type: "proposal", kind: "sale", total_kobo: 1_200_000, paid_kobo: 0, outstanding_kobo: 1_200_000, customer: "Iya Bisi" },
  },
  {
    id: "yo-partial-sale", lang: "yo", message: "Mama Tunde ra oja ti o to 50k, o san 20k.",
    expected: { intent: "record_sale", language: "yo", customer_name: "Mama Tunde", items: [{ description: "oja", quantity: null, unit: null, unit_price: null }], total_amount: m(50000, "50k"), amount_paid: m(20000, "20k"), payment: "partial" },
    outcome: { type: "proposal", kind: "sale", total_kobo: 5_000_000, paid_kobo: 2_000_000, outstanding_kobo: 3_000_000, customer: "Mama Tunde" },
  },
  {
    id: "yo-number-words", lang: "yo", message: "Mo ta iresi apo meji fun Mama Tunde ni egberun marundinlaadorun. O san egberun lona aadota.",
    expected: { intent: "record_sale", language: "yo", customer_name: "Mama Tunde", items: [{ description: "iresi", quantity: 2, unit: "apo", unit_price: null }], total_amount: m(85000, "egberun marundinlaadorun"), amount_paid: m(50000, "egberun lona aadota"), payment: "partial" },
    outcome: { type: "proposal", kind: "sale", total_kobo: 8_500_000, paid_kobo: 5_000_000, outstanding_kobo: 3_500_000, customer: "Mama Tunde" },
    note: "Amounts in Yoruba words come from the model; the card flags them as 'understood from' the words for the trader to check.",
  },
  {
    id: "yo-expense", lang: "yo", message: "Mo na 5k lori oko lati lo si oja.",
    expected: { intent: "record_expense", language: "yo", amount: m(5000, "5k"), expense_category: "transport", expense_description: "oko lo si oja" },
    outcome: { type: "proposal", kind: "expense", amount_kobo: 500_000, category: "transport" },
  },
  {
    id: "yo-balance", lang: "yo", message: "Elo ni Mama Tunde je mi?",
    expected: { intent: "customer_balance", language: "yo", customer_name: "Mama Tunde" },
    outcome: { type: "answer", card: "balance", outstanding_kobo: 3_000_000 },
  },
  {
    id: "yo-balance-tones", lang: "yo", message: "Ẹlòó ni Màmá Túndé jẹ mí?",
    expected: { intent: "customer_balance", language: "yo", customer_name: "Màmá Túndé" },
    outcome: { type: "answer", card: "balance", outstanding_kobo: 3_000_000 },
    note: "Tone-marked spelling must still match the customer 'Mama Tunde'.",
  },
  {
    id: "yo-repayment", lang: "yo", message: "Mama Tunde san 10k fun gbese re.",
    expected: { intent: "record_repayment", language: "yo", customer_name: "Mama Tunde", amount: m(10000, "10k") },
    outcome: { type: "proposal", kind: "repayment", amount_kobo: 1_000_000, after_kobo: 2_000_000 },
  },
  {
    id: "yo-summary", lang: "yo", message: "Fi akopo oja oni han mi.",
    expected: { intent: "daily_summary", language: "yo" },
    outcome: { type: "answer", card: "summary" },
  },
  // ── Code-switching ───────────────────────────────────────────────────
  {
    id: "mix-yo-en-pcm", lang: "mixed", message: "Mama Tunde ra rice 30k, she pay 10k sha.",
    expected: { intent: "record_sale", language: "mixed", customer_name: "Mama Tunde", items: [{ description: "rice", quantity: null, unit: null, unit_price: null }], total_amount: m(30000, "30k"), amount_paid: m(10000, "10k"), payment: "partial" },
    outcome: { type: "proposal", kind: "sale", total_kobo: 3_000_000, paid_kobo: 1_000_000, outstanding_kobo: 2_000_000, customer: "Mama Tunde" },
  },
  {
    id: "mix-iya-alias", lang: "mixed", message: "Iya Tunde don pay 10k.",
    expected: { intent: "record_repayment", language: "mixed", customer_name: "Iya Tunde", amount: m(10000, "10k") },
    outcome: { type: "proposal", kind: "repayment", amount_kobo: 1_000_000, after_kobo: 2_000_000 },
    note: "'Iya' and 'Mama' are treated as the same honorific.",
  },
];

/** Complete a partial expected extraction with defaults (what a schema-valid model output looks like). */
export function fullExtraction(e: Expected): Extraction {
  return {
    language: e.language ?? "en",
    intent: e.intent,
    customer_name: e.customer_name ?? null,
    customer_phone: e.customer_phone ?? null,
    items: e.items ?? [],
    total_amount: e.total_amount ?? null,
    amount_paid: e.amount_paid ?? null,
    payment: e.payment ?? "unknown",
    amount: e.amount ?? null,
    expense_category: e.expense_category ?? null,
    expense_description: e.expense_description ?? null,
    sale_reference: e.sale_reference ?? null,
    destination: e.destination ?? null,
    answer: e.answer ?? null,
    analysis: e.analysis ?? null,
    live: e.live ?? false,
    record_kind: e.record_kind ?? null,
  };
}

// ── Voice-first command set ──────────────────────────────────────────────
// Navigation, spoken confirmation/cancellation and the many ways traders say
// money. Used by scripts/muyiwa-eval.ts (model quality, typed form of each
// sentence) and tests/muyiwa/voice.test.ts (our pipeline). These are scripted
// sentences, not recordings: they say nothing about audio accuracy.
export type CommandCase = {
  id: string;
  lang: "en" | "pcm" | "yo" | "mixed";
  message: string;
  expected: Expected;
  /** A pending card the trader is answering (for confirm/cancel cases). */
  pending?: { kind: "sale" | "expense" | "repayment" | "customer"; summary: string };
  /** What our pipeline must produce (omitted for confirm/cancel, covered by voice.test.ts). */
  outcome?: { navigate: string } | { amount_kobo: number } | { card: "summary" | "debtors" };
};

const PENDING_SALE = { kind: "sale" as const, summary: "This sale to Mama Tunde totals ₦50,000, fully paid." };

export const COMMAND_CASES: CommandCase[] = [
  // Navigation
  { id: "nav-en-sales", lang: "en", message: "Take me to my sales records.", expected: { intent: "navigate", destination: "sales_records" }, outcome: { navigate: "/records?tab=sales" } },
  { id: "nav-en-customers", lang: "en", message: "Open my customers.", expected: { intent: "navigate", destination: "customers" }, outcome: { navigate: "/customers" } },
  { id: "nav-en-records", lang: "en", message: "Muyiwa, go to records.", expected: { intent: "navigate", destination: "records" }, outcome: { navigate: "/records" } },
  { id: "nav-en-customer", lang: "en", message: "Open Mama Tunde's page.", expected: { intent: "navigate", destination: "customer", customer_name: "Mama Tunde" }, outcome: { navigate: "/customers/<id>" } },
  { id: "nav-pcm-records", lang: "pcm", message: "Carry me go my records.", expected: { intent: "navigate", destination: "records" }, outcome: { navigate: "/records" } },
  { id: "nav-pcm-expenses", lang: "pcm", message: "Open the page wey get my expenses.", expected: { intent: "navigate", destination: "expense_records" }, outcome: { navigate: "/records?tab=expenses" } },
  { id: "nav-yo-customers", lang: "yo", message: "Gbe mi lo si oju-ewe awon onibara mi.", expected: { intent: "navigate", destination: "customers" }, outcome: { navigate: "/customers" } },
  { id: "nav-yo-summary", lang: "yo", message: "Si oju-ewe akopo mi.", expected: { intent: "navigate", destination: "summary" }, outcome: { navigate: "/summary" } },
  // Information (not navigation)
  { id: "info-en-today", lang: "en", message: "Muyiwa, show me how much I made today.", expected: { intent: "daily_summary" }, outcome: { card: "summary" } },
  { id: "info-en-debts", lang: "en", message: "Show me all my outstanding debts.", expected: { intent: "outstanding_debt" }, outcome: { card: "debtors" } },
  { id: "info-pcm-debts", lang: "pcm", message: "Who and who dey owe me money?", expected: { intent: "outstanding_debt" }, outcome: { card: "debtors" } },
  // Spoken decisions on a pending card
  { id: "confirm-en", lang: "en", message: "Yes, confirm the sale.", expected: { intent: "confirm" }, pending: PENDING_SALE },
  { id: "confirm-pcm", lang: "pcm", message: "Yes o, make you save am.", expected: { intent: "confirm" }, pending: PENDING_SALE },
  { id: "confirm-yo", lang: "yo", message: "Bẹ́ẹ̀ni, fi pamọ́.", expected: { intent: "confirm" }, pending: PENDING_SALE },
  { id: "cancel-en", lang: "en", message: "Cancel that.", expected: { intent: "cancel" }, pending: PENDING_SALE },
  { id: "cancel-yo", lang: "yo", message: "Rara, fagile e.", expected: { intent: "cancel" }, pending: PENDING_SALE },
  // Ways of saying money
  { id: "cur-en-words", lang: "en", message: "I spent five thousand naira on transport.", expected: { intent: "record_expense", amount: m(5000, "five thousand naira"), expense_category: "transport" }, outcome: { amount_kobo: 500_000 } },
  { id: "cur-en-symbol", lang: "en", message: "I spent ₦12,500 on packaging.", expected: { intent: "record_expense", amount: m(12500, "₦12,500"), expense_category: "packaging" }, outcome: { amount_kobo: 1_250_000 } },
  { id: "cur-en-million", lang: "en", message: "I paid 1.5m for shop rent.", expected: { intent: "record_expense", amount: m(1500000, "1.5m"), expense_category: "rent" }, outcome: { amount_kobo: 150_000_000 } },
  { id: "cur-pcm-words", lang: "pcm", message: "I spend two hundred thousand buy goods from my supplier.", expected: { intent: "record_expense", amount: m(200000, "two hundred thousand"), expense_category: "stock_purchase" }, outcome: { amount_kobo: 20_000_000 } },
  { id: "cur-yo-words", lang: "yo", message: "Mo na egberun meji lori oko.", expected: { intent: "record_expense", amount: m(2000, "egberun meji"), expense_category: "transport" }, outcome: { amount_kobo: 200_000 } },
  { id: "cur-yo-tones", lang: "yo", message: "Mo na ẹgbẹ̀rún mẹ́wàá lórí iná.", expected: { intent: "record_expense", amount: m(10000, "ẹgbẹ̀rún mẹ́wàá"), expense_category: "electricity" }, outcome: { amount_kobo: 1_000_000 } },
];
