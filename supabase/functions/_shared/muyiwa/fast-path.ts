// Fast path (Prototype 1.3): common, unambiguous requests understood by rules, with
// no AI call. Each rule matches the WHOLE message, so a longer or unusual sentence
// always goes to the model. The output is the same Extraction the model produces, so
// it runs through exactly the same planner: customer resolution, database-priced
// previews and explicit confirmation are never skipped.
//
// Coverage is English and common Nigerian Pidgin; Yoruba requests go to the model.
import { AMOUNT, isPronoun, QTY, quantityOf } from "./conversation.ts";
import { emptyExtraction } from "./schema.ts";
import type { ConversationFocus, DetectedLang, ExpenseCategory, Extraction, MoneyMention, StockMode } from "./types.ts";
import { parseAmountTextToKobo } from "./money.ts";

const PCM = /\b(dey|don|wetin|abeg|una|wey|comot|wan|sabi|abi|oya|no be)\b/i;
const NAME = String.raw`([a-z][a-z.-]*(?:\s+[a-z][a-z.-]*){0,3}?)`;
const UNIT = String.raw`(?:(bags?|cartons?|crates?|pieces?|packs?|packets?|tins?|bottles?|units?|kg|kilos?|tubers?|baskets?|dozens?|rolls?|sachets?|boxes|box|paints?|mudus?|derica|congos?)\s+(?:of\s+)?)?`;

function money(text: string): MoneyMention | null {
  const t = text.replace(/\s+/g, "").replace(/naira$/i, "");
  const kobo = parseAmountTextToKobo(t);
  return kobo === null ? null : { naira: kobo / 100, text: text.trim() };
}

const strip = (s: string) =>
  s.trim()
    .replace(/[?.!]+$/, "")
    .replace(/^(hey\s+)?muyiwa[,:]?\s+/i, "")
    .replace(/^(please|abeg|pls)\s+/i, "")
    .replace(/\s+(please|abeg|pls)$/i, "")
    .replace(/\s+/g, " ")
    .trim();

const EXPENSE_WORDS: [RegExp, ExpenseCategory][] = [
  [/^(transport|transportation|t-?fare|okada|keke|bus|uber|bolt|fuel for (the )?(car|bus))$/i, "transport"],
  [/^(rent|shop rent|house rent)$/i, "rent"],
  [/^(light|nepa|electricity|power|fuel|diesel|petrol|generator|gen)$/i, "electricity"],
  [/^(staff|salary|salaries|wages|my (boy|girl|apprentice))$/i, "staff"],
  [/^(packaging|nylon|nylons|bags|carrier bags|wrappers)$/i, "packaging"],
  [/^(stock|goods|market goods|new stock)$/i, "stock_purchase"],
];

function stockUpdate(qty: string, unit: string | undefined, item: string, mode: StockMode, lang: DetectedLang): Extraction | null {
  const q = quantityOf(qty);
  if (q === null) return null;
  const ex = emptyExtraction("stock_update", lang);
  ex.stock_mode = mode;
  ex.items = [{ description: item.trim(), quantity: q, unit: unit ? unit.replace(/s$/i, "") : null, unit_price: null }];
  return ex;
}

type Rule = (s: string, lang: DetectedLang, focus: ConversationFocus | null) => Extraction | null;

const who = (name: string, focus: ConversationFocus | null): string | null =>
  isPronoun(name) ? focus?.customer ?? null : name.trim();

const rules: Rule[] = [
  // ── Summaries ──
  (s, lang) => {
    const today = /^(?:(?:show|give|tell)(?: me)?|what(?:'s| is| are)?|how much)?\s*(?:my\s+)?(?:today'?s?\s+(?:sales|summary|report|total|business)|(?:sales|summary|report|business) (?:for )?today|did i (?:sell|make) today|(?:i )?(?:sold|made|sell|make) today|how (?:was )?(?:market|business|sales) today)$/i;
    const pcm = /^(?:wetin|how much) i (?:sell|make|don sell|don make) today$|^how market (?:be )?today$/i;
    return today.test(s) || pcm.test(s) ? emptyExtraction("daily_summary", lang) : null;
  },
  (s, lang) => {
    const week = /^(?:(?:show|give|tell)(?: me)?|what(?:'s| is| are)?|how much)?\s*(?:my\s+)?(?:this week'?s?\s+(?:sales|summary|report|total)|weekly (?:summary|report)|(?:sales|summary|report) (?:for )?this week|did i (?:sell|make) this week|(?:wetin|how much) i (?:sell|make|don sell) this week)$/i;
    return week.test(s) ? emptyExtraction("weekly_summary", lang) : null;
  },
  // ── Debts ──
  (s, lang) =>
    /^(?:who (?:owes|dey owe|is owing|are owing|still owes) me(?: money)?|who (?:are|be) my debtors|(?:show|list|see)(?: me)?(?: my| all)? (?:debtors|debts|outstanding(?: debts?)?)|(?:my |total |all )?(?:outstanding debts?|debts)|how much (?:am i|i dey) (?:owed|being owed)|who never pay(?: me)?)$/i.test(s)
      ? emptyExtraction("outstanding_debt", lang)
      : null,
  (s, lang, f) => {
    const m =
      new RegExp(`^how much (?:does|do|is) ${NAME} (?:still )?(?:owe|owing)(?: me)?$`, "i").exec(s) ??
      new RegExp(`^how much ${NAME} (?:still )?(?:dey )?owe(?: me)?$`, "i").exec(s) ??
      new RegExp(`^(?:what(?:'s| is) |check |show(?: me)? )?${NAME}(?:'s|s)? (?:balance|debt|outstanding)$`, "i").exec(s);
    if (!m || /^(my|the|total|all|today)$/i.test(m[1])) return null;
    const ex = emptyExtraction("customer_balance", lang);
    ex.customer_name = who(m[1], f);
    return ex;
  },
  (s, lang, f) => {
    const m = new RegExp(`^(?:show(?: me)?|see|list|what about) ${NAME}(?:'s|s)? (?:history|transactions|records|sales|account)$`, "i").exec(s);
    if (!m || /^(my|the|all)$/i.test(m[1])) return null;
    const ex = emptyExtraction("customer_history", lang);
    ex.customer_name = who(m[1], f);
    return ex;
  },
  // ── Lists ──
  (s, lang) => {
    const m = /^(?:show|list|see|open)(?: me)?(?: my)? (?:recent |last |latest |all )?(sales|expenses|repayments|payments)(?: records| history)?$/i.exec(s);
    if (!m) return null;
    const w = m[1].toLowerCase();
    return emptyExtraction(w === "sales" ? "sales_history" : w === "expenses" ? "expense_history" : "repayment_history", lang);
  },
  (s, lang) => {
    const m = /^(?:open|go to|take me to|carry me go)(?: my| the)? (customers|records|summary|stock|inventory)(?: page)?$/i.exec(s);
    if (!m) return null;
    const ex = emptyExtraction("navigate", lang);
    const w = m[1].toLowerCase();
    ex.destination = w === "stock" || w === "inventory" ? "customers" : (w as "customers" | "records" | "summary");
    return ex;
  },
  // ── Stock ──
  (s, lang) => {
    if (/^(?:check|show|see)(?: me)?(?: my)? (?:stock|inventory)(?: levels?| list)?$|^(?:what(?:'s| is) )?(?:running )?low(?: on)? stock$|^low stock$|^what(?:'s| is) (?:finishing|running out)$/i.test(s)) {
      return emptyExtraction("stock_check", lang);
    }
    const m =
      /^how (?:many|much) (.{2,40}?) (?:do i have|have i got|(?:is|are) (?:left|remaining)|remain|dey remain|i get|i still get|(?:do i have )?in stock)$/i.exec(s) ??
      /^stock (?:of|for) (.{2,40})$/i.exec(s) ??
      /^check(?: my)? (.{2,40}?) stock$/i.exec(s);
    if (!m || /^(stock|inventory|balance)$/i.test(m[1])) return null;
    const ex = emptyExtraction("stock_check", lang);
    ex.items = [{ description: m[1].trim(), quantity: null, unit: null, unit_price: null }];
    return ex;
  },
  (s, lang) => {
    // Stock in/out/count with NO money mentioned (with money it may be an expense: the model decides).
    if (/₦|\bnaira\b|\d\s?k\b|\bfor\s+\d/i.test(s)) return null;
    const tries: [RegExp, StockMode][] = [
      [new RegExp(`^(?:i )?(?:received|got|restocked|collected|collect|added|add|brought in|just got) ${QTY} ${UNIT}(.{2,40}?)(?: (?:to|into) (?:my )?stock)?$`, "i"), "add"],
      [new RegExp(`^(?:i have|i get|i still have|i still get|there (?:is|are)) ${QTY} ${UNIT}(.{2,40}?) (?:left|remaining|in stock)$`, "i"), "set"],
      [new RegExp(`^${QTY} ${UNIT}(.{2,40}?) (?:remain|left|dey remain|remaining)$`, "i"), "set"],
      [new RegExp(`^(?:remove|take out|comot) ${QTY} ${UNIT}(.{2,40}?) from (?:my )?stock$`, "i"), "remove"],
    ];
    for (const [re, mode] of tries) {
      const m = re.exec(s);
      if (m) return stockUpdate(m[1], m[2], m[3], mode, lang);
    }
    const set = new RegExp(`^set (.{2,40}?) stock to ${QTY}$`, "i").exec(s);
    return set ? stockUpdate(set[2], undefined, set[1], "set", lang) : null;
  },
  // ── Reminders ──
  (s, lang, f) => {
    const m = new RegExp(`^(?:remind|send(?: a)? reminder to|draft(?: a)? reminder for|write(?: a)? reminder (?:to|for)|help me remind) ${NAME}(?: to pay| about (?:his|her|their|the) (?:debt|money|balance)| say make (?:he|she|dem) pay)?$`, "i").exec(s);
    if (!m) return null;
    const ex = emptyExtraction("debt_reminder", lang);
    ex.customer_name = who(m[1], f);
    return ex;
  },
  // ── Repayment: "Juwon paid 5k", "Mama Tunde don pay 10,000" ──
  (s, lang, f) => {
    const m = new RegExp(`^${NAME} (?:has |have )?(?:paid|pay|don pay|repaid|brought|bring|sent|send)(?: me)? ${AMOUNT}(?: back| for (?:his|her|their|the) (?:debt|balance)| (?:as|for) (?:part )?payment)?$`, "i").exec(s);
    if (!m || /^(i|we|they)$/i.test(m[1])) return null;
    const amt = money(m[2]);
    if (!amt) return null;
    const ex = emptyExtraction("record_repayment", lang);
    ex.customer_name = who(m[1], f);
    ex.amount = amt;
    return ex;
  },
  // ── Sale: "sold 3 bags of rice to Juwon for 45k (on credit)", "Juwon bought 2 cartons of indomie for 20k" ──
  (s, lang, f) => {
    const tail = String.raw`(?:\s+(each|per (?:one|bag|carton|piece|unit)))?(?:\s*,?\s*(on credit|for credit|credit|cash|paid(?: in full)?|(?:he|she|they) paid(?: everything| all)?|(?:he|she|they) (?:never|didn'?t|did not) pay))?`;
    let m = new RegExp(`^(?:i )?(?:sold|sell) ${QTY} ${UNIT}(.{2,40}?) to ${NAME} (?:for|at) ${AMOUNT}${tail}$`, "i").exec(s);
    let parts: { qty: string; unit?: string; item: string; name: string; amount: string; each?: string; pay?: string } | null = m
      ? { qty: m[1], unit: m[2], item: m[3], name: m[4], amount: m[5], each: m[6], pay: m[7] }
      : null;
    if (!parts) {
      m = new RegExp(`^${NAME} (?:bought|buy|took|collected|carry) ${QTY} ${UNIT}(.{2,40}?) (?:for|at) ${AMOUNT}${tail}$`, "i").exec(s);
      if (m && !/^(i|we)$/i.test(m[1])) parts = { name: m[1], qty: m[2], unit: m[3], item: m[4], amount: m[5], each: m[6], pay: m[7] };
    }
    if (!parts) return null;
    const q = quantityOf(parts.qty);
    const amt = money(parts.amount);
    if (q === null || !amt) return null;
    const ex = emptyExtraction("record_sale", lang);
    ex.customer_name = who(parts.name, f);
    ex.items = [{ description: parts.item.trim(), quantity: q, unit: parts.unit ? parts.unit.replace(/s$/i, "") : null, unit_price: parts.each ? amt : null }];
    if (!parts.each) ex.total_amount = amt;
    const p = (parts.pay ?? "").toLowerCase();
    ex.payment = /credit|never|didn|did not/.test(p) ? "none" : /cash|paid/.test(p) ? "full" : "unknown";
    return ex;
  },
  // ── Expense: "spent 2k on transport", "I paid 50k for rent" ──
  (s, lang) => {
    const m = new RegExp(`^(?:i )?(?:spent|spend|paid|pay|used|use|don spend) ${AMOUNT} (?:on|for) (.{2,40})$`, "i").exec(s);
    if (!m) return null;
    const amt = money(m[1]);
    if (!amt) return null;
    const what = m[2].trim();
    const cat = EXPENSE_WORDS.find(([re]) => re.test(what))?.[1];
    if (!cat) return null; // an unusual description: let the model categorise it
    const ex = emptyExtraction("record_expense", lang);
    ex.amount = amt;
    ex.expense_category = cat;
    ex.expense_description = what;
    return ex;
  },
];

/**
 * A rules-only interpretation, or null when the message needs the model.
 * Never used while Muyiwa is waiting for an answer to its own question (the
 * deterministic answer handling and the model own that).
 */
export function fastExtraction(text: string, focus: ConversationFocus | null): Extraction | null {
  if (text.length > 160) return null;
  const s = strip(text);
  if (!s || /[\u00C0-\u024F\u1E00-\u1EFF]/.test(s)) return null; // tone-marked Yoruba → model
  const lang: DetectedLang = PCM.test(s) ? "pcm" : "en";
  for (const rule of rules) {
    const ex = rule(s, lang, focus);
    if (ex) return ex;
  }
  return null;
}
