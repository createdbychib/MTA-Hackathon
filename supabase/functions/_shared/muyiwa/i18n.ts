// Muyiwa's replies. Every number in a reply is inserted from a database result —
// the model never writes reply text. Pidgin and Yoruba wording should be reviewed
// by native speakers (see docs/MUYIWA.md).
import type { Lang } from "./types.ts";

type Vars = Record<string, string | number>;
type Template = string | ((v: Vars) => string);

const T: Record<string, Record<Lang, Template>> = {
  greeting: {
    en: "Hello! I'm Muyiwa, your shop manager. Tell me about a sale, an expense or a payment you received — or ask me who owes you.",
    pcm: "How far! Na me be Muyiwa, your shop manager. Tell me wetin you sell, wetin you spend, or who pay you — or ask me who dey owe you.",
    yo: "E nle o! Emi ni Muyiwa, alakoso soobu yin. E so fun mi nipa oja ti e ta, owo ti e na, tabi owo ti won san — tabi e beere eni ti o je yin ni gbese.",
  },
  thanks: {
    en: "You're welcome! I'm here whenever you need me.",
    pcm: "No wahala! I dey here anytime you need me.",
    yo: "Ko si wahala! Mo wa nibi nigbakugba ti e ba nilo mi.",
  },
  presence: {
    en: "Yes, I'm here. What would you like to do?",
    pcm: "Yes, I dey here. Wetin you wan make we do?",
    yo: "Beeni, mo wa nibi. Kini e fe ki a se?",
  },
  capabilities: {
    en: "I keep your shop's records: tell me a sale, an expense or a payment you received, and I'll prepare it for you to confirm. Ask me who owes you, what a customer owes, or for today's or this week's summary. You can also ask me general questions.",
    pcm: "I dey keep your shop records: tell me wetin you sell, wetin you spend or who pay you, I go prepare am make you confirm. Ask me who dey owe you, how much customer owe, or today or this week summary. You fit ask me general questions too.",
    yo: "Mo n tọju akosile soobu yin: e so oja ti e ta, owo ti e na tabi owo ti won san fun mi, maa pese re ki e jerisi. E beere eni ti o je yin, gbese onibara kan, tabi akopo oni tabi ti ose yii. E tun le bi mi ni awon ibeere gbogbogbo.",
  },
  goodbye: {
    en: "Goodbye! Your records are saved.",
    pcm: "Bye bye! Your records dey safe.",
    yo: "O daabo! Akosile yin wa ni ipamo.",
  },
  help: {
    en: 'Try: "Mama Tunde bought rice for 50k, she paid 20k", "I spent 5k on transport", "Tunde paid 10k", "How much does Mama Tunde owe?" or "Today\'s summary".',
    pcm: 'Try am like: "Mama Tunde buy rice 50k, she don pay 20k", "I spend 5k for transport", "Tunde pay 10k", "How much Mama Tunde dey owe?" or "Show me today summary".',
    yo: 'E gbiyanju: "Mama Tunde ra iresi 50k, o san 20k", "Mo na 5k lori oko", "Tunde san 10k", "Elo ni Mama Tunde je mi?" tabi "Akopo oni".',
  },
  unsupported: {
    en: "I can't do that one here. I can record and remove sales, expenses and repayments, look up customers, stock and summaries, and answer general questions.",
    pcm: "I no fit do that one here. I fit keep your sales, expenses and money wey customer pay back, check customers and summary, and answer general questions.",
    yo: "Mi o le se iyen nibi. Mo le toju oja tita, inawo ati sisan gbese, wo awon onibara ati akopo, ki n si dahun awon ibeere gbogbogbo.",
  },
  live_off: {
    en: "I can't look up current information (like today's prices, exchange rates or news) from here, so I won't guess a number. Please check a trusted source.",
    pcm: "I no fit check current information (like today price, exchange rate or news) from here, so I no go guess number. Abeg check from person wey you trust.",
    yo: "Mi o le wo alaye ti o wa lowolowo (bii owo oja oni, oṣuwọn paṣipaarọ tabi iroyin) lati ibi, nitorina n ko ni ṣe amoro nọmba. Jọwọ ṣayẹwo orisun ti o gbẹkẹle.",
  },
  live_failed: {
    en: "I couldn't get a reliable answer to that just now. I won't guess. Please try again in a moment.",
    pcm: "I no fit get correct answer for that just now. I no go guess. Abeg try again small time.",
    yo: "Mi o rii idahun ti o daju si iyẹn bayi. N ko ni ṣe amoro. Jọwọ gbiyanju lẹẹkansi laipẹ.",
  },
  general_unknown: {
    en: "I'm not sure about that one. Ask me another way, or ask me about your shop.",
    pcm: "I no too sure about that one. Ask am another way, or ask me about your shop.",
    yo: "Ko da mi loju nipa iyen. E beere ni ona miiran, tabi e beere nipa soobu yin.",
  },
  ask_total: {
    en: "How much was the sale in total?",
    pcm: "How much be the total for this sale?",
    yo: "Elo ni apapo owo oja yii?",
  },
  ask_paid: {
    en: (v) => `How much did ${v.who} pay now? (Say 0 if nothing.)`,
    pcm: (v) => `How much ${v.who} don pay now? (Talk 0 if e never pay anything.)`,
    yo: (v) => `Elo ni ${v.who} san bayii? (E so 0 ti ko ba san nkankan.)`,
  },
  ask_customer_for_credit: {
    en: "Part of this sale is unpaid. Who is owing — what is the customer's name?",
    pcm: "Part of this money never complete. Who dey owe — wetin be the customer name?",
    yo: "Apa kan owo yii ko tii san. Ta ni o je gbese naa — kini oruko onibara naa?",
  },
  ask_customer_name: {
    en: "Which customer is this for?",
    pcm: "Na which customer?",
    yo: "Onibara wo ni?",
  },
  ask_amount: {
    en: "How much was it?",
    pcm: "How much e be?",
    yo: "Elo ni?",
  },
  ask_which_customer: {
    en: (v) => `I have more than one customer matching "${v.name}". Which one?`,
    pcm: (v) => `I get more than one customer wey be "${v.name}". Na which one?`,
    yo: (v) => `Onibara ju eyokan lo ni oruko "${v.name}". Ewo ni?`,
  },
  confirm_new_customer: {
    en: (v) => `I don't have "${v.name}" in your customers.${v.similar ? ` Did you mean ${v.similar}?` : ""} Should I add "${v.name}" as a new customer?`,
    pcm: (v) => `"${v.name}" no dey your customer list.${v.similar ? ` Abi na ${v.similar} you mean?` : ""} Make I add "${v.name}" as new customer?`,
    yo: (v) => `"${v.name}" ko si ninu awon onibara yin.${v.similar ? ` Se ${v.similar} ni e n so?` : ""} Se ki n fi "${v.name}" kun bi onibara tuntun?`,
  },
  customer_not_found: {
    en: (v) => `I can't find a customer called "${v.name}".${v.similar ? ` Did you mean ${v.similar}?` : ""}`,
    pcm: (v) => `I no see any customer wey dem dey call "${v.name}".${v.similar ? ` Abi na ${v.similar}?` : ""}`,
    yo: (v) => `Mi o ri onibara ti oruko re n je "${v.name}".${v.similar ? ` Se ${v.similar} ni?` : ""}`,
  },
  customer_exists: {
    en: (v) => `${v.name} is already one of your customers.`,
    pcm: (v) => `${v.name} don already dey your customer list.`,
    yo: (v) => `${v.name} ti wa ninu awon onibara yin tele.`,
  },
  ask_which_sale: {
    en: (v) => `${v.name} has ${v.count} unpaid sales. Which sale is this payment for?`,
    pcm: (v) => `${v.name} get ${v.count} sales wey never finish pay. Na for which one this money be?`,
    yo: (v) => `${v.name} ni oja ${v.count} ti ko tii san tan. Oja wo ni owo yii wa fun?`,
  },
  no_debt: {
    en: (v) => `${v.name} doesn't owe you anything right now.`,
    pcm: (v) => `${v.name} no dey owe you anything now.`,
    yo: (v) => `${v.name} ko je yin ni gbese kankan bayii.`,
  },
  balance: {
    en: (v) => `From your records, ${v.name} owes you ${v.amount} across ${v.count} unpaid ${Number(v.count) === 1 ? "sale" : "sales"}.`,
    pcm: (v) => `For your record, ${v.name} dey owe you ${v.amount} for ${v.count} sale${Number(v.count) === 1 ? "" : "s"} wey never finish pay.`,
    yo: (v) => `Gege bi akosile yin, ${v.name} je yin ${v.amount} lori oja ${v.count} ti ko tii san tan.`,
  },
  balance_zero: {
    en: (v) => `From your records, ${v.name} doesn't owe you anything.`,
    pcm: (v) => `For your record, ${v.name} no dey owe you anything.`,
    yo: (v) => `Gege bi akosile yin, ${v.name} ko je yin ni gbese kankan.`,
  },
  amount_mismatch: {
    en: (v) => `I want to be sure about the amount "${v.text}". Is it ${v.a} or ${v.b}? Please type the amount again in figures.`,
    pcm: (v) => `Make I sure of the money "${v.text}". Na ${v.a} abi ${v.b}? Abeg type am again for number.`,
    yo: (v) => `Mo fe da mi loju nipa owo "${v.text}". Se ${v.a} ni tabi ${v.b}? E jowo te iye owo naa ni nomba.`,
  },
  items_total_mismatch: {
    en: (v) => `The items add up to ${v.items}, but you said the total is ${v.total}. Which is correct?`,
    pcm: (v) => `The items add reach ${v.items}, but you talk say total na ${v.total}. Which one correct?`,
    yo: (v) => `Apapo awon oja je ${v.items}, sugbon e so pe apapo je ${v.total}. Ewo lo peye?`,
  },
  proposal: {
    en: "Please check the details below. Nothing is saved until you confirm — say “yes, save it” or tap Confirm.",
    pcm: "Abeg check am well. Nothing go save until you confirm — talk “yes, save am” or press Confirm.",
    yo: "E jowo se ayewo re. Ko si nkan ti a o fipamo titi e o fi jerisi — e so “beeni, fi pamo” tabi e te Confirm.",
  },
  proposal_sale: {
    en: (v) => `This sale${v.who ? ` to ${v.who}` : ""} totals ${v.total}${v.owed ? `; ${v.paid} paid now and ${v.owed} on credit` : ", fully paid"}.`,
    pcm: (v) => `This sale${v.who ? ` to ${v.who}` : ""} na ${v.total}${v.owed ? `; dem pay ${v.paid} now, ${v.owed} remain for credit` : ", dem pay finish"}.`,
    yo: (v) => `Oja yii${v.who ? ` fun ${v.who}` : ""} je ${v.total}${v.owed ? `; won san ${v.paid} bayii, ${v.owed} si je gbese` : ", won ti san tan"}.`,
  },
  proposal_repayment: {
    en: (v) => `${v.who} pays ${v.amount} for sale ${v.sale}; ${v.left} will be left on that sale.`,
    pcm: (v) => `${v.who} pay ${v.amount} for sale ${v.sale}; ${v.left} go remain for that sale.`,
    yo: (v) => `${v.who} san ${v.amount} fun oja ${v.sale}; ${v.left} ni yoo ku lori re.`,
  },
  proposal_expense: {
    en: (v) => `An expense of ${v.amount}.`,
    pcm: (v) => `Expense wey be ${v.amount}.`,
    yo: (v) => `Inawo ti ${v.amount}.`,
  },
  proposal_customer: {
    en: (v) => `Add ${v.name} as a customer.`,
    pcm: (v) => `Add ${v.name} as customer.`,
    yo: (v) => `Fi ${v.name} kun awon onibara.`,
  },
  proposal_question: {
    en: "Should I save it? Say “yes, save it”, or say cancel.",
    pcm: "Make I save am? Talk “yes, save am”, or talk cancel.",
    yo: "Se ki n fi pamo? E so “beeni, fi pamo”, tabi e so “fagile”.",
  },
  speak_summary_today: {
    en: (v) => `Today you sold ${v.sales} from ${v.count} sales and received ${v.cash} in cash.${v.credit ? ` ${v.credit} went out on credit.` : ""} You spent ${v.spent} on expenses.`,
    pcm: (v) => `Today you sell ${v.sales} for ${v.count} sales, and ${v.cash} enter as cash.${v.credit ? ` ${v.credit} na credit.` : ""} You spend ${v.spent} for expenses.`,
    yo: (v) => `Loni e ta oja ti ${v.sales} ni igba ${v.count}, e si gba ${v.cash} ni owo.${v.credit ? ` ${v.credit} je gbese.` : ""} E na ${v.spent} lori inawo.`,
  },
  speak_summary_week: {
    en: (v) => `This week you sold ${v.sales} from ${v.count} sales and received ${v.cash} in cash.${v.credit ? ` ${v.credit} went out on credit.` : ""} You spent ${v.spent} on expenses.`,
    pcm: (v) => `This week you sell ${v.sales} for ${v.count} sales, and ${v.cash} enter as cash.${v.credit ? ` ${v.credit} na credit.` : ""} You spend ${v.spent} for expenses.`,
    yo: (v) => `Ni ose yii e ta oja ti ${v.sales} ni igba ${v.count}, e si gba ${v.cash} ni owo.${v.credit ? ` ${v.credit} je gbese.` : ""} E na ${v.spent} lori inawo.`,
  },
  speak_history: {
    en: (v) => `Your latest ${v.what} are on the screen. The most recent is ${v.amount}${v.who ? ` for ${v.who}` : ""}.`,
    pcm: (v) => `Your latest ${v.what} dey for screen. The last one na ${v.amount}${v.who ? ` for ${v.who}` : ""}.`,
    yo: (v) => `${v.what} yin to sese waye wa loju iboju. Eyi to keyin je ${v.amount}${v.who ? ` fun ${v.who}` : ""}.`,
  },
  voice_stop: { en: "Okay.", pcm: "Okay.", yo: "O dara." },
  voice_repeat: { en: "Here it is again.", pcm: "I go talk am again.", yo: "Mo tun so o." },
  voice_slower: { en: "Okay, I'll speak more slowly.", pcm: "Okay, I go talk small small.", yo: "O dara, maa so o ni pele." },
  voice_mute: {
    en: "Okay, I'll reply in text only. Say “speak to me” to hear my voice again.",
    pcm: "Okay, I go reply for text only. Talk “speak to me” if you wan hear my voice again.",
    yo: "O dara, maa fesi ni ikowe nikan. E so “speak to me” lati gbo ohun mi lekan si.",
  },
  voice_unmute: { en: "Okay, I'll speak my replies.", pcm: "Okay, I go dey talk my reply.", yo: "O dara, maa maa so esi mi jade." },
  voice_nothing: { en: "There's nothing for me to repeat yet.", pcm: "Nothing dey for me to repeat yet.", yo: "Ko si nkan ti mo le tun so." },
  screen_scroll_down: { en: "Scrolling down.", pcm: "I dey scroll down.", yo: "Mo n lọ sísàlẹ̀." },
  screen_scroll_up: { en: "Scrolling up.", pcm: "I dey scroll up.", yo: "Mo n lọ sókè." },
  screen_scroll_top: { en: "Back to the top.", pcm: "I don go top.", yo: "Mo ti dé òkè." },
  screen_scroll_bottom: { en: "Going to the bottom.", pcm: "I dey go bottom.", yo: "Mo n lọ sí ìsàlẹ̀ pátápátá." },
  screen_back: { en: "Going back.", pcm: "I dey go back.", yo: "Mo n padà sẹ́yìn." },
  screen_read: { en: "Here's what's on this page.", pcm: "See wetin dey this page.", yo: "Ohun tó wà lójú ìwé yìí rèé." },
  screen_tap: {
    en: (v) => `Tapping ${v.target}.`,
    pcm: (v) => `I dey press ${v.target}.`,
    yo: (v) => `Mo n tẹ ${v.target}.`,
  },
  navigating: {
    en: (v) => `Opening ${v.place}.`,
    pcm: (v) => `I dey open ${v.place}.`,
    yo: (v) => `Mo n si ${v.place}.`,
  },
  navigate_where: {
    en: "Which page should I open — Records, Customers or Summary?",
    pcm: "Which page make I open — Records, Customers or Summary?",
    yo: "Oju-ewe wo ni ki n si — Records, Customers tabi Summary?",
  },
  nothing_to_confirm: {
    en: "There's nothing waiting for your confirmation right now.",
    pcm: "Nothing dey wait for you to confirm now.",
    yo: "Ko si nkan ti o n duro de ijerisi yin bayii.",
  },
  confirm_unclear: {
    en: "I haven't saved it. To save, say “yes, save it” or tap Confirm. To drop it, say “cancel”.",
    pcm: "I never save am. To save, talk “yes, save am” or press Confirm. To comot am, talk “cancel”.",
    yo: "Mi o tii fi pamo. Lati fi pamo, e so “beeni, fi pamo” tabi e te Confirm. Lati fagile, e so “fagile”.",
  },
  confirmed_sale: {
    en: (v) => `Done — sale ${v.ref} for ${v.total} is saved.${v.owed ? ` ${v.who} now owes ${v.owed} on it.` : " It is fully paid."}`,
    pcm: (v) => `E don enter — sale ${v.ref} wey be ${v.total} don save.${v.owed ? ` ${v.who} still dey owe ${v.owed} for am.` : " Dem don pay finish."}`,
    yo: (v) => `O ti wole — oja ${v.ref} ti ${v.total} ti wa ni ipamo.${v.owed ? ` ${v.who} si je ${v.owed} lori re.` : " Won ti san tan."}`,
  },
  confirmed_repayment: {
    en: (v) => `Done — ${v.amount} received (${v.ref}) for ${v.sale}. ${v.left === "₦0" ? "That sale is now fully paid." : `${v.left} is left on that sale.`} ${v.who} now owes ${v.total} in total.`,
    pcm: (v) => `E don enter — ${v.amount} don land (${v.ref}) for ${v.sale}. ${v.left === "₦0" ? "That sale don pay finish." : `${v.left} remain for that sale.`} ${v.who} still dey owe ${v.total} total.`,
    yo: (v) => `O ti wole — a ti gba ${v.amount} (${v.ref}) fun ${v.sale}. ${v.left === "₦0" ? "Won ti san oja yen tan." : `${v.left} lo ku lori oja yen.`} Apapo gbese ${v.who} je ${v.total}.`,
  },
  confirmed_expense: {
    en: (v) => `Done — expense ${v.ref} of ${v.amount} is saved.`,
    pcm: (v) => `E don enter — expense ${v.ref} wey be ${v.amount} don save.`,
    yo: (v) => `O ti wole — inawo ${v.ref} ti ${v.amount} ti wa ni ipamo.`,
  },
  confirmed_customer: {
    en: (v) => `Done — ${v.name} is now one of your customers.`,
    pcm: (v) => `E don enter — ${v.name} don join your customers.`,
    yo: (v) => `O ti wole — ${v.name} ti di onibara yin.`,
  },
  cancelled: { en: "Okay, cancelled. Nothing was saved.", pcm: "No wahala, I don cancel am. Nothing save.", yo: "O dara, mo ti fagile. Ko si nkan ti a fipamo." },
  expired: {
    en: "That card expired before it was confirmed, so nothing was saved. Tell me again and I'll prepare a fresh one.",
    pcm: "That card don expire before you confirm, so nothing save. Talk am again make I prepare new one.",
    yo: "Kaadi yen ti pari ki e to jerisi, nitorina ko si nkan ti a fipamo. E so fun mi lekan si.",
  },
  already_done: { en: "That was already saved — I didn't record it twice.", pcm: "That one don save before — I no record am two times.", yo: "A ti fi iyen pamo tele — mi o ko o lemeji." },
  no_longer_active: { en: "That card is no longer active.", pcm: "That card no dey active again.", yo: "Kaadi yen ko sise mo." },
  prepare_failed: {
    en: (v) => `I couldn't prepare that: ${v.reason}`,
    pcm: (v) => `I no fit prepare am: ${v.reason}`,
    yo: (v) => `Mi o le pese iyen: ${v.reason}`,
  },
  confirm_failed: {
    en: (v) => `It was NOT saved: ${v.reason} You can try again — it won't be recorded twice.`,
    pcm: (v) => `E NO save: ${v.reason} You fit try again — e no go record two times.`,
    yo: (v) => `A KO fi pamo: ${v.reason} E le gbiyanju lekan si — a ko ni ko o lemeji.`,
  },
  ai_timeout: { en: "Sorry, I'm taking too long to think. Please send that again.", pcm: "Sorry, e dey take long. Abeg send am again.", yo: "E ma binu, o n pe ju. E jowo fi ranse lekan si." },
  ai_busy: { en: "I'm getting too many requests right now. Please wait a moment and try again.", pcm: "Plenty request dey come now. Abeg wait small, try again.", yo: "Ibeere po ju bayii. E duro die ki e tun gbiyanju." },
  ai_unavailable: { en: "I can't reach my language service right now. You can still use Records directly.", pcm: "I no fit reach my language service now. You fit still use Records.", yo: "Mi o le de ise ede mi bayii. E si le lo Records taara." },
  ai_malformed: { en: "Sorry, I didn't quite get that. Could you say it another way?", pcm: "Sorry, I no too understand. Abeg talk am another way.", yo: "E ma binu, ko ye mi daadaa. E jowo so o ni ona miiran." },
  data_unavailable: {
    en: "I couldn't load your records just now. Nothing was saved — please try again.",
    pcm: "I no fit load your records now. Nothing save — abeg try again.",
    yo: "Mi o le gbe akosile yin jade bayii. Ko si nkan ti a fipamo — e jowo tun gbiyanju.",
  },
  no_speech: { en: "I didn't hear anything. Please try again.", pcm: "I no hear anything. Abeg try again.", yo: "Mi o gbo nkankan. E jowo tun gbiyanju." },
  voice_unclear: {
    en: "I couldn't hear that clearly. Please say it again.",
    pcm: "I no hear am well. Abeg talk am again.",
    yo: "Mi o gbo o daadaa. E jowo tun so o.",
  },
  too_fast: { en: "You're sending messages very quickly. Please wait a minute.", pcm: "You dey send message too fast. Abeg wait one minute.", yo: "E n fi ranse ni kiakia ju. E duro iseju kan." },
  nothing_to_cancel: { en: "Okay. What would you like to do?", pcm: "Okay. Wetin you wan do?", yo: "O dara. Kini e fe se?" },
  summary_today: {
    en: "Here is today from your records:",
    pcm: "See today own for your record:",
    yo: "Eyi ni ti oni lati inu akosile yin:",
  },
  summary_week: { en: "Here is this week from your records:", pcm: "See this week own for your record:", yo: "Eyi ni ti ose yii lati inu akosile yin:" },
  debtors: {
    en: (v) => `Customers owe you ${v.total} in total.`,
    pcm: (v) => `Your customers dey owe you ${v.total} total.`,
    yo: (v) => `Apapo gbese ti awon onibara je yin je ${v.total}.`,
  },
  debtors_none: { en: "Nobody owes you money right now.", pcm: "Nobody dey owe you money now.", yo: "Ko si eni ti o je yin ni owo bayii." },
  history: { en: (v) => `Your latest ${v.what}:`, pcm: (v) => `Your latest ${v.what}:`, yo: (v) => `${v.what} yin to sese waye:` },
  history_empty: { en: (v) => `You have no ${v.what} recorded yet.`, pcm: (v) => `You never record any ${v.what}.`, yo: (v) => `E ko tii se akosile ${v.what} kankan.` },
  customers_found: { en: (v) => `I found ${v.count} matching customer(s):`, pcm: (v) => `I see ${v.count} customer wey match:`, yo: (v) => `Mo ri onibara ${v.count}:` },
  customers_none: { en: "No customers match that.", pcm: "No customer match am.", yo: "Ko si onibara ti o baamu." },
  yes_add: { en: (v) => `Yes, add ${v.name}`, pcm: (v) => `Yes, add ${v.name}`, yo: (v) => `Beeni, fi ${v.name} kun` },
  no_word: { en: "No, cancel", pcm: "No, cancel am", yo: "Rara, fagile" },
  // ── Prototype 1.3/1.4 (Pidgin and Yoruba need native review) ──
  ai_cancelled: { en: "Okay, I stopped.", pcm: "Okay, I don stop.", yo: "O dara, mo ti duro." },
  interrupted: {
    en: "Okay, I stopped. Nothing was saved. What would you like instead?",
    pcm: "Okay, I don stop. Nothing save. Wetin you want make I do?",
    yo: "O dara, mo ti duro. Ko si ohun ti a fi pamo. Kini e fe dipo be?",
  },
  memory_saved: {
    en: (v) => `Noted: ${v.note}. I'll keep that with your notes. (Notes are not records: amounts and balances always come from your saved records.)`,
    pcm: (v) => `I don note am: ${v.note}. (Na note only — money and balance dey come from your saved records.)`,
    yo: (v) => `Mo ti ko o sile: ${v.note}. (Akiyesi ni, kii se akosile owo: iye owo ati gbese wa lati inu akosile ti a ti fipamo.)`,
  },
  memory_failed: {
    en: "I couldn't save that note right now. Nothing was stored — please try again.",
    pcm: "I no fit save that note now. Nothing save — abeg try again.",
    yo: "Mi o le fi akiyesi yen pamo bayii. Ko si nkan ti a fipamo — e tun gbiyanju.",
  },
  memory_none: {
    en: "You haven't asked me to remember anything yet. Say \"Remember that …\" and I'll keep it.",
    pcm: "You never ask me to remember anything. Talk \"Remember that …\" and I go keep am.",
    yo: "E ko ti beere ki n ranti nkankan. E so pe \"Ranti pe …\" n o si fi pamo.",
  },
  memory_none_about: {
    en: (v) => `I don't have any notes about ${v.name}. (Their sales, balance and payments are in your records — ask me "How much does ${v.name} owe?")`,
    pcm: (v) => `I no get any note about ${v.name}. (Their sales and balance dey your records.)`,
    yo: (v) => `Mi o ni akiyesi kankan nipa ${v.name}. (Akosile tita ati gbese re wa ninu akosile yin.)`,
  },
  memory_about: {
    en: (v) => `Here is what you told me about ${v.name} — your own words, not calculated figures:`,
    pcm: (v) => `Na wetin you tell me about ${v.name} — your own words, no be calculated figures:`,
    yo: (v) => `Eyi ni ohun ti e so fun mi nipa ${v.name} — oro yin ni, kii se iye owo ti a ro:`,
  },
  memory_all: {
    en: "Here are your most recent notes — your own words, not calculated figures:",
    pcm: "Na your latest notes — your own words, no be calculated figures:",
    yo: "Awon akiyesi yin to wa laipe niyi — oro yin ni, kii se iye owo ti a ro:",
  },
  digest_none: {
    en: "I don't have an earlier conversation to look back on yet. Your saved records are always available in Records.",
    pcm: "I no get earlier chat to look back on. Your saved records dey Records.",
    yo: "Mi o ti ni ifọrọwerọ iṣaaju lati wo pada. Akosile yin wa ninu Records.",
  },
  digest_intro: {
    en: "Here are your last conversations (what we talked about, not proof of any record):",
    pcm: "Na your last chats (wetin we talk, no be proof of any record):",
    yo: "Awon ifọrọwerọ yin to koja (ohun ti a soro nipa, kii se eri akosile):",
  },
  digest_foot: {
    en: "Open History to continue any of them. Anything you recorded is in Records.",
    pcm: "Open History to continue any. Wetin you record dey Records.",
    yo: "Ṣii History lati tesiwaju. Ohun ti e ko sile wa ninu Records.",
  },
  saved_cannot_amend: {
    en: "That one is already saved, so I can't edit it in place. But I can remove it: say \"remove it\", then tell me the correct details and I'll record them.",
    pcm: "That one don save already, so I no fit change am. But I fit remove am: talk say \"remove am\", then tell me the correct one make I record am.",
    yo: "Won ti fi eyi pamo, nitori naa mi o le yipada. Sugbon mo le yo o kuro: so pe \"yo o kuro\", leyin naa so alaye to peye fun mi.",
  },
  save_failed_note: {
    en: "I could not save that — nothing was recorded. The card below is still here: tap Save to retry.",
    pcm: "I no fit save am — nothing record. The card still dey: press Save make we try again.",
    yo: "Mi o le fi pamo — ko si ohun ti a ko sile. Kaadi na si wa nibe: te Save lati tun gbiyanju.",
  },
  not_saved_yet: {
    en: "Okay, I haven't saved it. The card is cancelled; tell me when you want to record it.",
    pcm: "Okay, I never save am. I don cancel the card; tell me when you wan record am.",
    yo: "O dara, mi o tii fi pamo. Mo ti fagile kaadi naa; e so fun mi nigba ti e ba fe ko sile.",
  },
  amended: { en: "Updated.", pcm: "I don change am.", yo: "Mo ti se atunse re." },
  amend_nothing: {
    en: "There's nothing waiting to change. Tell me the sale or payment again with the right details.",
    pcm: "Nothing dey wait to change. Tell me the sale or payment again with the correct details.",
    yo: "Ko si ohun ti o n duro de atunse. E tun so oja tabi sisan naa pelu alaye to pe.",
  },
  another_nothing: {
    en: "I don't have a recent sale to repeat. Tell me what you sold.",
    pcm: "I no get recent sale wey I fit repeat. Tell me wetin you sell.",
    yo: "Ko si oja kan laipe ti mo le tun se. E so ohun ti e ta.",
  },
  no_focus_customer: {
    en: "Which customer do you mean?",
    pcm: "Which customer you dey talk about?",
    yo: "Onibara wo ni e n so?",
  },
  backup_service: {
    en: "My main service was busy, so a backup service understood this.",
    pcm: "My main service busy, so backup service understand this one.",
    yo: "Ise akoko mi n se lowo, nitorina ise afẹyinti ni o gbo eyi.",
  },
  backup_heard: {
    en: "A backup speech service heard this. Please check names and amounts before you confirm.",
    pcm: "Backup speech service hear this one. Abeg check names and amounts before you confirm.",
    yo: "Ise ohun afẹyinti ni o gbo eyi. E jowo se ayewo oruko ati iye owo ki e to jerisi.",
  },
  // Stock
  stock_none: {
    en: "You have no products in your stock list yet. Tell me when stock comes in, e.g. \"I received 10 bags of rice\".",
    pcm: "You never get product for your stock list. Tell me when stock land, like \"I collect 10 bags of rice\".",
    yo: "Ko si oja kankan ninu akosile oja yin sibe. E so fun mi nigba ti oja ba de, bi \"mo gba apo iresi mewa\".",
  },
  stock_not_found: {
    en: (v) => `I can't find ${v.name} in your stock list.`,
    pcm: (v) => `I no see ${v.name} for your stock list.`,
    yo: (v) => `Mi o ri ${v.name} ninu akosile oja yin.`,
  },
  stock_one: {
    en: (v) => `You have ${v.qty} ${v.name} in stock.${v.low ? " That's at or below your low-stock level — time to restock." : ""}`,
    pcm: (v) => `You get ${v.qty} ${v.name} for stock.${v.low ? " E don reach your low-stock level — time to restock." : ""}`,
    yo: (v) => `E ni ${v.qty} ${v.name} ninu oja.${v.low ? " O ti de ipele oja kekere yin — e ra kun." : ""}`,
  },
  stock_all: {
    en: (v) => `You have ${v.count} products in stock.${Number(v.low) > 0 ? ` ${v.low} running low: ${v.names}.` : " None is running low."}`,
    pcm: (v) => `You get ${v.count} products for stock.${Number(v.low) > 0 ? ` ${v.low} don dey finish: ${v.names}.` : " None dey finish."}`,
    yo: (v) => `E ni oja ${v.count} ninu akosile.${Number(v.low) > 0 ? ` ${v.low} n tan: ${v.names}.` : " Ko si eyi ti o n tan."}`,
  },
  stock_untracked: {
    en: (v) => `${v.name} is in your list, but its quantity isn't being tracked. Tell me how many you have, e.g. "I have 12 ${v.name}".`,
    pcm: (v) => `${v.name} dey your list, but I no dey track how many. Tell me how many you get, like "I get 12 ${v.name}".`,
    yo: (v) => `${v.name} wa ninu akosile, sugbon a ko ka iye re. E so iye ti e ni, bi "mo ni ${v.name} mejila".`,
  },
  stock_need_details: {
    en: "Tell me the product and how many, e.g. \"I received 10 bags of rice\" or \"I have 5 cartons of Indomie left\".",
    pcm: "Tell me the product and how many, like \"I collect 10 bags of rice\" or \"5 cartons of Indomie remain\".",
    yo: "E so oja ati iye, bi \"mo gba apo iresi mewa\" tabi \"paali Indomie marun lo ku\".",
  },
  proposal_stock: {
    en: (v) => v.mode === "add" ? `Add ${v.qty} ${v.name} to stock${v.after !== "" ? ` (you'll have ${v.after})` : ""}.` : v.mode === "remove" ? `Remove ${v.qty} ${v.name} from stock (${v.after} left).` : `Set ${v.name} stock to ${v.qty}.`,
    pcm: (v) => v.mode === "add" ? `Add ${v.qty} ${v.name} to stock${v.after !== "" ? ` (e go be ${v.after})` : ""}.` : v.mode === "remove" ? `Comot ${v.qty} ${v.name} from stock (${v.after} go remain).` : `Make ${v.name} stock be ${v.qty}.`,
    yo: (v) => v.mode === "add" ? `Fi ${v.qty} ${v.name} kun oja${v.after !== "" ? ` (yoo je ${v.after})` : ""}.` : v.mode === "remove" ? `Yo ${v.qty} ${v.name} kuro ninu oja (${v.after} lo ku).` : `So oja ${v.name} di ${v.qty}.`,
  },
  confirmed_stock: {
    en: (v) => `Stock updated: ${v.name} now ${v.after}.`,
    pcm: (v) => `Stock don update: ${v.name} na ${v.after} now.`,
    yo: (v) => `A ti se atunse oja: ${v.name} je ${v.after} bayii.`,
  },
  // Removing a saved record (a reversal: the row stays in history, marked removed)
  proposal_void: {
    en: (v) => `Remove ${v.what}${v.ref ? ` ${v.ref}` : ""}${v.detail ? ` (${v.detail})` : ""}? It stays in your history, marked as removed.`,
    pcm: (v) => `Comot ${v.what}${v.ref ? ` ${v.ref}` : ""}${v.detail ? ` (${v.detail})` : ""}? E go still dey your history, we go mark am as removed.`,
    yo: (v) => `Yo ${v.what}${v.ref ? ` ${v.ref}` : ""}${v.detail ? ` (${v.detail})` : ""} kuro? O maa wa ninu itan, a o si samisi re bi eyi ti a yo kuro.`,
  },
  confirmed_void: {
    en: (v) => `Done. ${v.what}${v.ref ? ` ${v.ref}` : ""}${v.detail ? ` (${v.detail})` : ""} is removed. It stays in your history, marked as removed.`,
    pcm: (v) => `Done. I don comot ${v.what}${v.ref ? ` ${v.ref}` : ""}${v.detail ? ` (${v.detail})` : ""}. E still dey your history as removed.`,
    yo: (v) => `Ti pari. A ti yo ${v.what}${v.ref ? ` ${v.ref}` : ""}${v.detail ? ` (${v.detail})` : ""} kuro. O wa ninu itan bi eyi ti a yo kuro.`,
  },
  void_not_found: {
    en: "I couldn't find a saved record that matches that. Tell me which one (for example \"the noodles expense\" or \"Mama Tunde's sale\"), or open Records.",
    pcm: "I no see saved record wey match that one. Tell me which one (like \"the noodles expense\" or \"Mama Tunde sale\"), or open Records.",
    yo: "Mi o ri akosile ti o baamu iyen. So eyi ti o je (bi \"inawo noodles\" tabi \"tita Mama Tunde\"), tabi si Records.",
  },
  void_which: {
    en: (v) => `I found ${v.count} that could match. Which one should I remove?`,
    pcm: (v) => `I see ${v.count} wey fit match. Which one make I comot?`,
    yo: (v) => `Mo ri ${v.count} ti o le baamu. Ewo ni ki n yo kuro?`,
  },
  void_old_note: {
    en: (v) => `This is your most recent ${v.what}, from ${v.date}. Please check it's the one you mean.`,
    pcm: (v) => `Na your last ${v.what} be this, from ${v.date}. Abeg check say na the one you mean.`,
    yo: (v) => `Eyi ni ${v.what} to kehin yin, lati ${v.date}. E jowo e ri daju pe eyi ni e tumo si.`,
  },
  void_what: {
    en: (v) => (v.kind === "sale" ? "sale" : v.kind === "repayment" ? "repayment" : "expense"),
    pcm: (v) => (v.kind === "sale" ? "sale" : v.kind === "repayment" ? "repayment" : "expense"),
    yo: (v) => (v.kind === "sale" ? "tita" : v.kind === "repayment" ? "sisan gbese" : "inawo"),
  },
  // Debt reminders (the trader sends them; Muyiwa never sends messages)
  reminder_none: {
    en: (v) => `${v.name} doesn't owe you anything, so there's nothing to remind them about.`,
    pcm: (v) => `${v.name} no owe you anything, so no need to remind am.`,
    yo: (v) => `${v.name} ko je yin ni gbese kankan, nitorina ko si nkan lati ran leti.`,
  },
  reminder_ready: {
    en: (v) => `Here's a reminder for ${v.name} (owes ${v.amount}). Check it, then send it yourself — I don't send messages.`,
    pcm: (v) => `See reminder for ${v.name} (e owe ${v.amount}). Check am, then you send am yourself — I no dey send message.`,
    yo: (v) => `Eyi ni iranti fun ${v.name} (gbese ${v.amount}). E ye e wo, ki e fi ranse funra yin — mi o ki n fi ifiranse ranse.`,
  },
  reminder_message: {
    en: (v) => `Good day ${v.name}, this is a friendly reminder from ${v.shop} that your balance of ${v.amount} is still outstanding. Please let me know when you can pay. Thank you!`,
    pcm: (v) => `Good day ${v.name}, na ${v.shop} dey remind you small say your balance of ${v.amount} still dey. Abeg let me know when you fit pay. Thank you!`,
    yo: (v) => `E kaaro ${v.name}, ${v.shop} ni o n ran yin leti pe gbese ${v.amount} si wa lorun yin. E jowo e je ki n mo igba ti e le san. E se o!`,
  },
};

export function t(lang: Lang, key: keyof typeof T, vars: Vars = {}): string {
  const entry = T[key]?.[lang] ?? T[key]?.en;
  if (!entry) return key;
  return typeof entry === "function" ? entry(vars) : entry;
}

export const HISTORY_WHAT: Record<"sale" | "expense" | "repayment" | "customer", Record<Lang, string>> = {
  sale: { en: "sales", pcm: "sales", yo: "oja tita" },
  expense: { en: "expenses", pcm: "expenses", yo: "inawo" },
  repayment: { en: "repayments", pcm: "money wey dem pay back", yo: "sisan gbese" },
  customer: { en: "transactions for this customer", pcm: "transactions for this customer", yo: "idunadura onibara yii" },
};

export const PLACE_NAMES: Record<string, Record<Lang, string>> = {
  assistant: { en: "your chat with Muyiwa", pcm: "your chat with Muyiwa", yo: "ifọrọwerọ yin pelu Muyiwa" },
  records: { en: "your records", pcm: "your records", yo: "akosile yin" },
  sales_records: { en: "your sales records", pcm: "your sales records", yo: "akosile oja tita yin" },
  expense_records: { en: "your expense records", pcm: "your expense records", yo: "akosile inawo yin" },
  repayment_records: { en: "your repayment records", pcm: "your repayment records", yo: "akosile sisan gbese yin" },
  customers: { en: "your customers", pcm: "your customers", yo: "awon onibara yin" },
  summary: { en: "your summary", pcm: "your summary", yo: "akopo yin" },
};

export function toLang(l: string | null | undefined): Lang {
  return l === "pcm" || l === "yo" ? l : "en";
}
