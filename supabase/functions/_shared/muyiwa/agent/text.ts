// Deterministic wording for analysis results, in English, Nigerian Pidgin and Yoruba. Every figure comes
// from Facts. This is both the default answer and the fallback whenever the model's wording is rejected.
import type { Delta } from "../analytics/compare.ts";
import { formatKobo } from "../money.ts";
import type { Lang } from "../types.ts";
import type { PeriodPreset } from "./analysis.ts";
import type { Facts } from "./facts.ts";

const PERIOD: Record<PeriodPreset, Record<Lang, string>> = {
  today: { en: "today", pcm: "today", yo: "lónìí" },
  yesterday: { en: "yesterday", pcm: "yesterday", yo: "lánàá" },
  this_week: { en: "this week", pcm: "this week", yo: "ọ̀sẹ̀ yìí" },
  last_week: { en: "last week", pcm: "last week", yo: "ọ̀sẹ̀ tó kọjá" },
  this_month: { en: "this month", pcm: "this month", yo: "oṣù yìí" },
  last_month: { en: "last month", pcm: "last month", yo: "oṣù tó kọjá" },
  last_7_days: { en: "in the last 7 days", pcm: "for the last 7 days", yo: "ní ọjọ́ méje tó kọjá" },
  last_30_days: { en: "in the last 30 days", pcm: "for the last 30 days", yo: "ní ọgbọ̀n ọjọ́ tó kọjá" },
  last_90_days: { en: "in the last 90 days", pcm: "for the last 90 days", yo: "ní ọgọ́run ọjọ́ tó kọjá (90)" },
};
export const periodLabel = (p: PeriodPreset, lang: Lang) => PERIOD[p][lang];

const CATEGORY: Record<string, Record<Lang, string>> = {
  stock_purchase: { en: "stock purchases", pcm: "stock wey you buy", yo: "ẹrù tí o rà" },
  transport: { en: "transport", pcm: "transport", yo: "ìrìnàjò" },
  rent: { en: "rent", pcm: "rent", yo: "owó ilé" },
  electricity: { en: "electricity and fuel", pcm: "light and fuel", yo: "iná àti epo" },
  staff: { en: "staff", pcm: "staff", yo: "owó òṣìṣẹ́" },
  packaging: { en: "packaging", pcm: "packaging", yo: "ìdìpọ̀" },
  other: { en: "other costs", pcm: "other costs", yo: "àwọn ìnáwó mìíràn" },
};
const cat = (c: string, lang: Lang) => CATEGORY[c]?.[lang] ?? c.replace(/_/g, " ");

const money = formatKobo;
const pct = (d: { direction: Delta["direction"]; change_pct: number | null }, lang: Lang): string => {
  if (d.direction === "flat") return { en: "no change", pcm: "no change", yo: "kò yípadà" }[lang];
  if (d.change_pct === null) return { en: "new, nothing before", pcm: "new, nothing before", yo: "tuntun, kò sí tẹ́lẹ̀" }[lang];
  const a = Math.abs(d.change_pct);
  return d.direction === "up" ? { en: `up ${a}%`, pcm: `up ${a}%`, yo: `ó pọ̀ sí i ${a}%` }[lang] : { en: `down ${a}%`, pcm: `down ${a}%`, yo: `ó dínkù ${a}%` }[lang];
};
const join = (xs: string[]) => xs.join(", ");

export type Rendered = { text: string; speech: string };
const same = (text: string): Rendered => ({ text, speech: text });

export function renderAnalysis(lang: Lang, f: Facts, preset: PeriodPreset, product?: string | null): Rendered {
  const L = periodLabel(preset, lang);
  switch (f.kind) {
    case "period_summary": {
      const s = f.summary!;
      if (s.sales_count === 0 && !s.expenses_kobo) return same({ en: `No sales or expenses recorded ${L}.`, pcm: `No sale or expense dey for ${L}.`, yo: `Kò sí títà tàbí ìnáwó tí a kọ sílẹ̀ ${L}.` }[lang]);
      const parts: string[] = [];
      parts.push({ en: `${L[0].toUpperCase()}${L.slice(1)}: you sold ${money(s.revenue_kobo)} in ${s.sales_count} ${s.sales_count === 1 ? "sale" : "sales"}.`, pcm: `${L[0].toUpperCase()}${L.slice(1)}: you sell ${money(s.revenue_kobo)} for ${s.sales_count} ${s.sales_count === 1 ? "sale" : "sales"}.`, yo: `${L[0].toUpperCase()}${L.slice(1)}: o tà ${money(s.revenue_kobo)} nínú ọjà ${s.sales_count}.` }[lang]);
      if (s.cash_received_kobo !== null) parts.push({ en: `Cash received: ${money(s.cash_received_kobo)}.`, pcm: `Cash wey enter: ${money(s.cash_received_kobo)}.`, yo: `Owó tí o gbà: ${money(s.cash_received_kobo)}.` }[lang]);
      if (s.expenses_kobo !== null) parts.push({ en: `Expenses: ${money(s.expenses_kobo)}.`, pcm: `Expenses: ${money(s.expenses_kobo)}.`, yo: `Ìnáwó: ${money(s.expenses_kobo)}.` }[lang]);
      if (s.operating_result_kobo !== null) parts.push({ en: `Sales minus expenses: ${money(s.operating_result_kobo)} (not your profit; it ignores what the stock cost).`, pcm: `Sales minus expenses: ${money(s.operating_result_kobo)} (no be profit o; e no count wetin stock cost).`, yo: `Títà láìsí ìnáwó: ${money(s.operating_result_kobo)} (kì í ṣe èrè gan-an; kò ka iye tí ẹrù náà ná).` }[lang]);
      if (s.outstanding_kobo) parts.push({ en: `Customers owe you ${money(s.outstanding_kobo)} in total today.`, pcm: `Customers dey owe you ${money(s.outstanding_kobo)} today.`, yo: `Àwọn oníbàárà jẹ ọ́ ní ${money(s.outstanding_kobo)} lápapọ̀ lónìí.` }[lang]);
      if (f.comparison) parts.push({ en: `Compared with ${f.compare!.from} to ${f.compare!.to}, sales are ${pct(f.comparison.revenue, lang)}.`, pcm: `If you compare am with ${f.compare!.from} to ${f.compare!.to}, sales ${pct(f.comparison.revenue, lang)}.`, yo: `Tí a bá fi wé ${f.compare!.from} sí ${f.compare!.to}, títà ${pct(f.comparison.revenue, lang)}.` }[lang]);
      return same(parts.join(" "));
    }
    case "period_compare": {
      const c = f.comparison!, s = f.summary!;
      const lines = [
        { en: `Sales ${L}: ${money(s.revenue_kobo)} against ${money(c.revenue.previous_kobo)} before (${pct(c.revenue, lang)}).`, pcm: `Sales ${L}: ${money(s.revenue_kobo)} against ${money(c.revenue.previous_kobo)} before (${pct(c.revenue, lang)}).`, yo: `Títà ${L}: ${money(s.revenue_kobo)} dípò ${money(c.revenue.previous_kobo)} tẹ́lẹ̀ (${pct(c.revenue, lang)}).` }[lang],
      ];
      if (c.expenses) lines.push({ en: `Expenses: ${money(c.expenses.current_kobo)} against ${money(c.expenses.previous_kobo)} (${pct(c.expenses, lang)}).`, pcm: `Expenses: ${money(c.expenses.current_kobo)} against ${money(c.expenses.previous_kobo)} (${pct(c.expenses, lang)}).`, yo: `Ìnáwó: ${money(c.expenses.current_kobo)} dípò ${money(c.expenses.previous_kobo)} (${pct(c.expenses, lang)}).` }[lang]);
      lines.push({ en: `Compared period: ${f.compare!.from} to ${f.compare!.to}.`, pcm: `Period wey we compare: ${f.compare!.from} to ${f.compare!.to}.`, yo: `Àkókò tí a fi wé: ${f.compare!.from} sí ${f.compare!.to}.` }[lang]);
      return same(lines.join(" "));
    }
    case "expense_change": {
      const c = f.comparison?.expenses, top = f.categories?.[0];
      if (!c) return same({ en: "I could not compare your expenses for those periods.", pcm: "I no fit compare your expenses for those periods.", yo: "N kò lè fi ìnáwó rẹ àwọn àkókò náà wé ara wọn." }[lang]);
      if (c.previous_kobo === 0 && c.current_kobo === 0) return same({ en: `No expenses recorded ${L} or in the period before it.`, pcm: `No expense dey ${L} or the period before am.`, yo: `Kò sí ìnáwó tí a kọ ${L} tàbí àkókò ṣáájú rẹ̀.` }[lang]);
      const head = { en: `Your expenses ${L} are ${money(c.current_kobo)} against ${money(c.previous_kobo)} before (${pct(c, lang)}).`, pcm: `Your expenses ${L} na ${money(c.current_kobo)} against ${money(c.previous_kobo)} before (${pct(c, lang)}).`, yo: `Ìnáwó rẹ ${L} jẹ́ ${money(c.current_kobo)} dípò ${money(c.previous_kobo)} tẹ́lẹ̀ (${pct(c, lang)}).` }[lang];
      if (!top || top.change_kobo === 0) return same(head);
      const share = top.share_of_increase_pct !== null && (c.direction === "up" || c.direction === "new") ? ` (${top.share_of_increase_pct}%)` : "";
      const biggest = { en: ` The biggest change is ${cat(top.category, lang)}: ${money(top.current_kobo)} against ${money(top.previous_kobo)}${share}.`, pcm: ` The biggest change na ${cat(top.category, lang)}: ${money(top.current_kobo)} against ${money(top.previous_kobo)}${share}.`, yo: ` Ìyípadà tó tóbi jù ni ${cat(top.category, lang)}: ${money(top.current_kobo)} dípò ${money(top.previous_kobo)}${share}.` }[lang];
      return same(head + biggest);
    }
    case "top_debtors": {
      const d = f.debtors!;
      if (d.count === 0) return same({ en: "Nobody owes you anything right now.", pcm: "Nobody dey owe you now.", yo: "Kò sí ẹni tó jẹ ọ́ ní gbèsè nísinsin yìí." }[lang]);
      const list = join(d.rows.map((r) => `${r.name} ${money(r.outstanding_kobo)}`));
      return same({ en: `${d.count} ${d.count === 1 ? "customer owes" : "customers owe"} you ${money(d.total_kobo)} in total. ${d.rows.length > 1 ? "Most owed" : "Owed"}: ${list}.`, pcm: `${d.count} ${d.count === 1 ? "customer dey" : "customers dey"} owe you ${money(d.total_kobo)} for total. ${d.rows.length > 1 ? "Who owe pass" : "Owed"}: ${list}.`, yo: `${d.count} oníbàárà jẹ ọ́ ní ${money(d.total_kobo)} lápapọ̀. ${d.rows.length > 1 ? "Àwọn tó jẹ jù" : "Gbèsè"}: ${list}.` }[lang]);
    }
    case "inactive_customers": {
      const i = f.inactive!;
      if (i.count === 0) return same({ en: `Every customer has bought in the last ${i.threshold_days} days.`, pcm: `Every customer don buy for the last ${i.threshold_days} days.`, yo: `Gbogbo oníbàárà ti ra nǹkan láàrin ọjọ́ ${i.threshold_days} tó kọjá.` }[lang]);
      const list = join(i.rows.map((r) => `${r.name} (${r.days_since_last})`));
      return same({ en: `${i.count} ${i.count === 1 ? "customer has" : "customers have"} not bought for over ${i.threshold_days} days. Longest away (days): ${list}.`, pcm: `${i.count} ${i.count === 1 ? "customer no buy" : "customers no buy"} for over ${i.threshold_days} days. Who don stay pass (days): ${list}.`, yo: `${i.count} oníbàárà kò ra nǹkan fún ju ọjọ́ ${i.threshold_days} lọ. Àwọn tó pẹ́ jù (ọjọ́): ${list}.` }[lang]);
    }
    case "restock_list": {
      const r = f.restock!;
      if (r.out.length === 0 && r.low.length === 0) return same({ en: "Nothing is out of stock or running low on your stock list.", pcm: "Nothing don finish or dey low for your stock list.", yo: "Kò sí ohun tó tán tàbí tó ń dín kù lórí àtòjọ ẹrù rẹ." }[lang]);
      const out = r.out.length ? { en: `Out of stock: ${join(r.out)}. `, pcm: `Don finish: ${join(r.out)}. `, yo: `Ó ti tán: ${join(r.out)}. ` }[lang] : "";
      const low = r.low.length ? { en: `Running low: ${join(r.low.map((x) => `${x.name} (${x.stock}${x.unit ? ` ${x.unit}` : ""})`))}. `, pcm: `Dey low: ${join(r.low.map((x) => `${x.name} (${x.stock}${x.unit ? ` ${x.unit}` : ""})`))}. `, yo: `Ó ń dín kù: ${join(r.low.map((x) => `${x.name} (${x.stock}${x.unit ? ` ${x.unit}` : ""})`))}. ` }[lang] : "";
      return same(out + low + { en: "Stock counts are what you entered, minus sales of products with the same name.", pcm: "Na the stock numbers wey you enter, minus wetin you sell wey get the same name.", yo: "Iye ẹrù ni èyí tí o kọ sílẹ̀, láìka ohun tí o tà tí orúkọ rẹ̀ bá ara mu." }[lang]);
    }
    case "forecast": {
      const x = f.forecast!;
      if (!x.ok) return same(x.reason === "no_activity"
        ? { en: "There are no sales recorded yet, so I cannot forecast.", pcm: "No sale dey recorded yet, so I no fit forecast.", yo: "Kò tíì sí títà tí a kọ, nítorí náà n kò lè sọ tẹ́lẹ̀." }[lang]
        : { en: `I need at least ${x.need} full weeks of sales to forecast, and you have ${x.have}. Keep recording and I will be able to.`, pcm: `I need at least ${x.need} full weeks of sales to forecast, you get ${x.have}. Keep recording make I fit do am.`, yo: `Mo nílò ó kéré jù ọ̀sẹ̀ kíkún ${x.need} ti títà láti sọ tẹ́lẹ̀, o sì ní ${x.have}. Máa kọ sílẹ̀ nìṣó.` }[lang]);
      const low = x.confidence === "low" ? { en: " Confidence is low because there is not much history.", pcm: " Confidence low because history no plenty.", yo: " Ìdánilójú kéré nítorí pé ìtàn kò pọ̀." }[lang] : "";
      return same({ en: `Next week I expect about ${money(x.next.point_kobo)} in sales, likely between ${money(x.next.low_kobo)} and ${money(x.next.high_kobo)}. This is based on your last ${x.weeks_of_history} full weeks and ignores seasons and holidays.${low} It is a guide, not a promise.`, pcm: `Next week I expect about ${money(x.next.point_kobo)} for sales, e fit be between ${money(x.next.low_kobo)} and ${money(x.next.high_kobo)}. E base on your last ${x.weeks_of_history} full weeks and e no consider season or holiday.${low} Na guide, no be promise.`, yo: `Ní ọ̀sẹ̀ tó ń bọ̀ mo retí nǹkan bí ${money(x.next.point_kobo)} ní títà, ó lè wà láàrin ${money(x.next.low_kobo)} àti ${money(x.next.high_kobo)}. Ó dá lórí ọ̀sẹ̀ kíkún ${x.weeks_of_history} tó kọjá, kò sì ka àsìkò tàbí ọdún.${low} Ìtọ́nisọ́nà ni, kì í ṣe ìlérí.` }[lang]);
    }
    case "business_impact": {
      const s = f.summary!;
      const top = f.categories?.[0];
      const base = { en: `I cannot check outside news. What your own records show ${L}: sales ${money(s.revenue_kobo)}${s.expenses_kobo !== null ? `, expenses ${money(s.expenses_kobo)}` : ""}.`, pcm: `I no fit check outside news. Wetin your records show ${L}: sales ${money(s.revenue_kobo)}${s.expenses_kobo !== null ? `, expenses ${money(s.expenses_kobo)}` : ""}.`, yo: `N kò lè ṣàyẹ̀wò ìròyìn òde. Ohun tí àkọsílẹ̀ rẹ fi hàn ${L}: títà ${money(s.revenue_kobo)}${s.expenses_kobo !== null ? `, ìnáwó ${money(s.expenses_kobo)}` : ""}.` }[lang];
      const more = top && top.change_kobo !== 0 ? { en: ` Your biggest cost change is ${cat(top.category, lang)} (${money(top.current_kobo)} against ${money(top.previous_kobo)}).`, pcm: ` Your biggest cost change na ${cat(top.category, lang)} (${money(top.current_kobo)} against ${money(top.previous_kobo)}).`, yo: ` Ìyípadà ìnáwó tó tóbi jù ni ${cat(top.category, lang)} (${money(top.current_kobo)} dípò ${money(top.previous_kobo)}).` }[lang] : "";
      return same(base + more);
    }
    case "day_review": {
      const s = f.summary!, d = f.debtors!, a = f.advice;
      const sold = s.sales_count === 0
        ? { en: `No sales were recorded ${L}.`, pcm: `No sale dey recorded ${L}.`, yo: `Kò sí títà tí a kọ sílẹ̀ ${L}.` }[lang]
        : { en: `${L[0].toUpperCase()}${L.slice(1)} you sold ${money(s.revenue_kobo)} in ${s.sales_count} ${s.sales_count === 1 ? "sale" : "sales"}${s.cash_received_kobo !== null ? ` and received ${money(s.cash_received_kobo)}` : ""}.`, pcm: `${L[0].toUpperCase()}${L.slice(1)} you sell ${money(s.revenue_kobo)} for ${s.sales_count} ${s.sales_count === 1 ? "sale" : "sales"}${s.cash_received_kobo !== null ? ` and ${money(s.cash_received_kobo)} enter` : ""}.`, yo: `${L[0].toUpperCase()}${L.slice(1)} o tà ${money(s.revenue_kobo)} ní ${s.sales_count} títà${s.cash_received_kobo !== null ? `, o sì gbà ${money(s.cash_received_kobo)}` : ""}.` }[lang];
      const top = d.rows[0];
      const owe = !top
        ? { en: "Nobody owes you right now.", pcm: "Nobody dey owe you now.", yo: "Kò sí ẹni tó jẹ ọ́ báyìí." }[lang]
        : { en: `Your biggest debtor is ${top.name}, who owes ${money(top.outstanding_kobo)} (${d.count} ${d.count === 1 ? "customer owes" : "customers owe"} ${money(d.total_kobo)} in all).`, pcm: `Your biggest debtor na ${top.name}, wey dey owe ${money(top.outstanding_kobo)} (${d.count} ${d.count === 1 ? "customer dey" : "customers dey"} owe ${money(d.total_kobo)} for all).`, yo: `Ẹni tó jẹ ọ́ jù ni ${top.name}, tó jẹ ${money(top.outstanding_kobo)} (${d.count} jẹ ọ́ ${money(d.total_kobo)} lápapọ̀).` }[lang];
      let stockPart = "";
      if (a?.match) {
        const m = a.match, u = m.unit ? ` ${m.unit}` : "";
        const stock = m.stock === null ? { en: "no stock count entered yet", pcm: "you never enter stock count", yo: "o kò tíì kọ iye ẹrù" }[lang] : `${m.stock}${u}`;
        const cover = m.days_of_cover !== null && m.sold_last_30_days > 0
          ? { en: ` At the last-30-day pace (${m.sold_last_30_days}${u} sold) that covers about ${m.days_of_cover} days.`, pcm: ` For the last-30-day speed (${m.sold_last_30_days}${u} sold) e go reach about ${m.days_of_cover} days.`, yo: ` Ní ìwọ̀n ọgbọ̀n ọjọ́ tó kọjá (${m.sold_last_30_days}${u} tí a tà) ó máa tó nǹkan bí ọjọ́ ${m.days_of_cover}.` }[lang]
          : { en: " There is not enough sales history to estimate how long it will last.", pcm: " Sales history no reach to estimate how long e go last.", yo: " Ìtàn títà kò tó láti sọ bí yóò ṣe pẹ́ tó." }[lang];
        stockPart = ` ${{ en: `${m.name}: ${stock} in stock.`, pcm: `${m.name}: ${stock} dey stock.`, yo: `${m.name}: ${stock} wà nílé.` }[lang]}${cover}`;
      } else stockPart = ` ${{ en: "No stocked product is low or out right now.", pcm: "No stocked product dey low or finish now.", yo: "Kò sí ọjà tó ń dín kù tàbí tó ti tán báyìí." }[lang]}`;
      return same(`${sold} ${owe}${stockPart} ${{ en: "Stock counts are what you entered.", pcm: "Na the stock count wey you enter.", yo: "Iye tí o kọ ni." }[lang]}`);
    }
    case "restock_advice": {
      const a = f.advice!;
      if (!a.match) {
        const asked = a.asked_for ?? product ?? "";
        const low = a.others_low.length ? ` ${{ en: "Low or out now", pcm: "Wey low or don finish now", yo: "Tó ń dín kù tàbí tó ti tán" }[lang]}: ${join(a.others_low)}.` : "";
        return same(asked
          ? { en: `I cannot find "${asked}" among your products.${low}`, pcm: `I no see "${asked}" for your products.${low}`, yo: `N kò rí "${asked}" nínú àwọn ọjà rẹ.${low}` }[lang]
          : { en: `Tell me which product you mean.${low}`, pcm: `Tell me which product you mean.${low}`, yo: `Sọ ọjà tí o ní lọ́kàn fún mi.${low}` }[lang]);
      }
      const m = a.match, u = m.unit ? ` ${m.unit}` : "";
      const stock = m.stock === null ? { en: "no stock count entered", pcm: "you never enter stock count", yo: "o kò tíì kọ iye ẹrù" }[lang] : `${m.stock}${u}`;
      const cover = m.days_of_cover !== null ? { en: ` At that pace it covers about ${m.days_of_cover} days.`, pcm: ` For that speed e go reach about ${m.days_of_cover} days.`, yo: ` Ní ìwọ̀n yẹn ó máa tó nǹkan bí ọjọ́ ${m.days_of_cover}.` }[lang] : "";
      return same({ en: `${m.name}: ${stock} in stock. You sold ${m.sold_last_30_days}${u} in the last 30 days.${cover} Stock counts are what you entered; I cannot see deliveries or supplier prices.`, pcm: `${m.name}: ${stock} dey stock. You sell ${m.sold_last_30_days}${u} for the last 30 days.${cover} Na the stock count wey you enter; I no fit see delivery or supplier price.`, yo: `${m.name}: ${stock} wà nílé. O tà ${m.sold_last_30_days}${u} láàrin ọgbọ̀n ọjọ́ tó kọjá.${cover} Iye tí o kọ ni; n kò lè rí ìfijíṣẹ́ tàbí owó olùpèsè.` }[lang]);
    }
  }
}

// ── Task-control and failure wording ─────────────────────────────────────
export const AGENT_TEXT = {
  paused: { en: "Okay, I have paused that. Say \"resume\" and I will continue from where I stopped.", pcm: "Ok, I don pause am. Talk \"resume\" make I continue from where I stop.", yo: "Ó dára, mo ti dá a dúró. Sọ \"resume\" kí n tẹ̀síwájú láti ibi tí mo dúró." },
  cancelled: { en: "Okay, I have stopped that. Nothing in your records was changed.", pcm: "Ok, I don stop am. Nothing change for your records.", yo: "Ó dára, mo ti dá a dúró. Kò sí ohun tó yípadà nínú àkọsílẹ̀ rẹ." },
  failed: { en: "I could not finish that analysis just now. Nothing in your records was changed. Please try again.", pcm: "I no fit finish that analysis now. Nothing change for your records. Abeg try again.", yo: "N kò lè parí àyẹ̀wò náà báyìí. Kò sí ohun tó yípadà nínú àkọsílẹ̀ rẹ. Jọ̀wọ́ gbìyànjú lẹ́ẹ̀kan sí i." },
  superseded: { en: "You changed the instruction, so I switched to the new one.", pcm: "You don change am, so I don switch to the new one.", yo: "Ẹ ti yí ìtọ́ni padà, nítorí náà mo ti yí sí tuntun." },
  busy: { en: "I am still working on your last request. Give me a moment.", pcm: "I still dey work on your last request. Give me small time.", yo: "Mo ṣì ń ṣiṣẹ́ lórí ìbéèrè rẹ tó kẹ́yìn. Fún mi ní ìṣẹ́jú kan." },
  too_many: { en: "You already have several requests waiting. Let some finish first.", pcm: "You don get plenty requests wey dey wait. Make some finish first.", yo: "O ní ọ̀pọ̀ ìbéèrè tó ń dúró. Jẹ́ kí àwọn kan parí ná." },
  queued: { en: "Okay, I will do that after the current task finishes.", pcm: "Ok, I go do am after the one wey dey run finish.", yo: "Ó dára, màá ṣe é lẹ́yìn tí iṣẹ́ tó ń lọ bá parí." },
  nothing_to_resume: { en: "There is nothing paused to resume.", pcm: "Nothing dey paused to resume.", yo: "Kò sí ohun tí a dá dúró tí a lè tẹ̀síwájú." },
  nothing_to_stop: { en: "There is nothing running to stop.", pcm: "Nothing dey run to stop.", yo: "Kò sí ohun tó ń lọ tí a lè dá dúró." },
} as const;
export const agentText = (key: keyof typeof AGENT_TEXT, lang: Lang): string => AGENT_TEXT[key][lang];
