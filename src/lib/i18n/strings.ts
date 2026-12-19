// Interface text (menus, buttons, agent activity, settings). One dictionary, no
// scattered literals in the converted components. {name} = the assistant's name.
//
// Coverage (Dec 17): English complete. Pidgin and Yoruba cover every key here.
// Igbo and Hausa (beta) cover navigation, the welcome screen and the main
// assistant controls; any missing key falls back to English and is reported by
// missingKeys(). ALL non-English text needs native-speaker review before release.
// Not yet converted to this dictionary: the Records, Customers & Stock and
// Summary pages and their forms (they still render English).

export const UI_LANGUAGES = ["en", "pcm", "yo", "ig", "ha"] as const;
export type UiLang = (typeof UI_LANGUAGES)[number];
export const UI_LANGUAGE_NAMES: Record<UiLang, { native: string; english: string; beta: boolean }> = {
  en: { native: "English", english: "English", beta: false },
  yo: { native: "Yorùbá", english: "Yoruba", beta: false },
  ha: { native: "Hausa", english: "Hausa", beta: true },
  ig: { native: "Igbo", english: "Igbo", beta: true },
  pcm: { native: "Naija Pidgin", english: "Nigerian Pidgin", beta: true },
};
/** BCP-47 tags for <html lang> and Intl formatting. */
export const UI_LOCALE: Record<UiLang, string> = { en: "en-NG", pcm: "pcm-NG", yo: "yo-NG", ig: "ig-NG", ha: "ha-NG" };

export function isUiLang(v: unknown): v is UiLang {
  return typeof v === "string" && (UI_LANGUAGES as readonly string[]).includes(v);
}

type Entry = { en: string } & Partial<Record<Exclude<UiLang, "en">, string>>;

export const STRINGS = {
  // Welcome (the example lines supplied by Chib; native review pending)
  "welcome.hello": { en: "Hello", pcm: "How far", yo: "Báwo", ig: "Ndewo", ha: "Sannu" },
  "welcome.prompt": { en: "Hello, select a language.", pcm: "How far, choose your language.", yo: "Báwo, yan èdè rẹ.", ig: "Ndewo, họrọ asụsụ gị.", ha: "Sannu, zaɓi harshenka." },
  "welcome.continue": { en: "Continue", pcm: "Make we go", yo: "Tẹ̀síwájú", ig: "Gaa n'ihu", ha: "Ci gaba" },
  "welcome.beta": { en: "Beta: some screens stay in English", pcm: "Beta: some page go still dey English", yo: "Beta: àwọn ojú-ewé kan ṣì wà ní Gẹ̀ẹ́sì", ig: "Beta: ụfọdụ ihuenyo ka dị n'asụsụ Bekee", ha: "Beta: wasu shafuka suna cikin Turanci" },
  "welcome.note": { en: "This sets the app's language. You can choose how {name} speaks to you separately in Settings.", pcm: "This one na for the app language. You fit choose how {name} go dey talk to you for Settings.", yo: "Èyí ni èdè ìṣàfilọ́lẹ̀. Ẹ lè yan èdè tí {name} yóò fi bá yín sọ̀rọ̀ ní Ètò." },

  // Navigation & shell
  "nav.home": { en: "Home", pcm: "Home", yo: "Ilé" },
  "nav.history": { en: "Conversations", pcm: "Chats", yo: "Àwọn ìfọ̀rọ̀wérọ̀" },
  "nav.interpreter": { en: "Interpreter", pcm: "Interpreter", yo: "Atúmọ̀" },
  "nav.more": { en: "More", pcm: "More", yo: "Àfikún" },
  "nav.assistant": { en: "Assistant", pcm: "Assistant", yo: "Olùrànlọ́wọ́", ig: "Onye enyemaka", ha: "Mataimaki" },
  "nav.records": { en: "Records", pcm: "Records", yo: "Àkọsílẹ̀", ig: "Ndekọ", ha: "Bayanai" },
  "nav.customers": { en: "Customers & Stock", pcm: "Customers & Stock", yo: "Oníbàárà àti Ọjà", ig: "Ndị ahịa na ngwaahịa", ha: "Abokan ciniki da kaya" },
  "nav.summary": { en: "Summary", pcm: "Summary", yo: "Àkópọ̀", ig: "Nchịkọta", ha: "Taƙaitawa" },
  "nav.analytics": { en: "Analytics", pcm: "Analytics", yo: "Ìtúpalẹ̀", ig: "Nyocha", ha: "Nazari" },
  "nav.settings": { en: "Settings", pcm: "Settings", yo: "Ètò", ig: "Ntọala", ha: "Saituna" },
  "shell.signOut": { en: "Sign out", pcm: "Comot", yo: "Jáde", ig: "Pụọ", ha: "Fita" },

  // Assistant chat
  "chat.subtitle": { en: "Your business assistant", pcm: "Your business assistant", yo: "Olùrànlọ́wọ́ iṣẹ́ yín", ig: "Onye enyemaka azụmahịa gị", ha: "Mataimakin kasuwancinka" },
  "chat.intro": {
    en: "Hello! I'm {name}, your business assistant. Tap the microphone, or go Live, and tell me about a sale, an expense or money a customer paid back. When you clearly tell me to record something, I save it and show you the confirmed result. If you're unsure, I show a card first and nothing is saved until you say “yes, save it” or tap Save.",
    pcm: "How far! Na me be {name}, your business assistant. Tap the microphone or enter Live, tell me wetin you sell, wetin you spend or who pay you back. If you clear talk say make I record am, I go save am and show you wetin the database confirm. If you no sure, I go show card first and nothing go save until you talk “yes, save am” or tap Save.",
    yo: "Ẹ n lẹ o! Èmi ni {name}, olùrànlọ́wọ́ iṣẹ́ yín. Ẹ tẹ gbohùngbohùn tàbí Live, kí ẹ sọ fún mi nípa ọjà tí ẹ tà, owó tí ẹ ná, tàbí owó tí oníbàárà san. Tí ẹ bá sọ ní kedere pé kí n kọ ọ́ sílẹ̀, màá fi pamọ́, màá sì fi ohun tí ibi ìpamọ́ jẹ́rìí sí hàn yín. Tí ẹ kò bá dá yín lójú, màá fi káàdì hàn àkọ́kọ́, kò sì sí ohun tí a ó fi pamọ́ títí ẹ ó fi sọ “bẹ́ẹ̀ni, fi pamọ́” tàbí tẹ Save.",
  },
  "chat.generalNote": { en: "General answer — not from your records", pcm: "General answer — e no come from your records", yo: "Ìdáhùn gbogbogbò — kò wá láti inú àkọsílẹ̀ yín" },
  "chat.newChat": { en: "New chat", pcm: "New chat", yo: "Ìjíròrò tuntun", ig: "Mkparịta ụka ọhụrụ", ha: "Sabuwar hira" },
  "chat.typeInstead": { en: "Or type instead…", pcm: "Or type am…", yo: "Tàbí kọ ọ́…", ig: "Ma ọ bụ dee ya…", ha: "Ko ka rubuta…" },
  "chat.tapToSpeak": { en: "Tap to speak", pcm: "Tap make you talk", yo: "Tẹ̀ kí ẹ sọ̀rọ̀", ig: "Pịa ka ị kwuo okwu", ha: "Taɓa don yin magana" },
  "chat.tapWhenDone": { en: "Tap again when you finish", pcm: "Tap am again when you finish", yo: "Tẹ̀ lẹ́ẹ̀kan sí i tí ẹ bá parí", ig: "Pịa ọzọ mgbe ị mechara", ha: "Sake taɓawa idan ka gama" },
  "chat.send": { en: "Send message", pcm: "Send message", yo: "Fi ránṣẹ́", ig: "Zipu ozi", ha: "Aika saƙo" },
  "chat.live": { en: "Live", pcm: "Live", yo: "Live", ig: "Live", ha: "Live" },
  "chat.liveHint": { en: "Talk without tapping", pcm: "Talk without tapping", yo: "Sọ̀rọ̀ láì tẹ bọ́tìnnì", ig: "Kwuo okwu na-enweghị ịpị", ha: "Yi magana ba tare da taɓawa ba" },

  // Recording panel
  "voice.listeningSpeak": { en: "Listening… speak now", pcm: "I dey listen… talk now", yo: "Mo ń gbọ́… ẹ sọ̀rọ̀", ig: "Ana m ege ntị… kwuo ugbu a", ha: "Ina saurare… yi magana yanzu" },
  "voice.listeningPause": { en: "Listening… pause when you're done", pcm: "I dey listen… stop small when you finish", yo: "Mo ń gbọ́… ẹ dákẹ́ díẹ̀ tí ẹ bá parí", ig: "Ana m ege ntị… kwụsịtụ mgbe ị mechara", ha: "Ina saurare… dakata idan ka gama" },
  "voice.nothingSent": { en: "Nothing is sent until you finish.", pcm: "Nothing go send until you finish.", yo: "Kò sí nǹkan tí a ó fi ránṣẹ́ títí ẹ ó fi parí.", ig: "Ọ dịghị ihe a ga-ezipu ruo mgbe ị mechara.", ha: "Ba a aika komai ba sai ka gama." },
  "voice.finish": { en: "Finish", pcm: "Finish", yo: "Parí", ig: "Mechaa", ha: "Gama" },
  "voice.cancel": { en: "Cancel", pcm: "Cancel", yo: "Fagilé", ig: "Kagbuo", ha: "Soke" },
  "voice.retry": { en: "Retry", pcm: "Try again", yo: "Tún gbìyànjú", ig: "Nwaa ọzọ", ha: "Sake gwadawa" },
  "voice.recordAgain": { en: "Record again", pcm: "Record again", yo: "Tún gba sílẹ̀", ig: "Dekọọ ọzọ", ha: "Sake nadi" },
  "voice.dismiss": { en: "Dismiss", pcm: "Close am", yo: "Pa á tì", ig: "Wepụ", ha: "Rufe" },
  "voice.youSaid": { en: "You said:", pcm: "You talk:", yo: "Ẹ sọ pé:", ig: "Ị kwuru:", ha: "Ka ce:" },
  "voice.openChat": { en: "Open chat", pcm: "Open chat", yo: "Ṣí ìjíròrò", ig: "Mepee mkparịta ụka", ha: "Buɗe hira" },
  "voice.close": { en: "Close", pcm: "Close", yo: "Pa á dé", ig: "Mechie", ha: "Rufe" },
  "voice.finishing": { en: "Finishing the recording…", pcm: "I dey finish the recording…", yo: "Mo ń parí gbígbàsílẹ̀…", ig: "Ana m emecha ndekọ ahụ…", ha: "Ina kammala nadin…" },
  "voice.sending": { en: "Sending your recording…", pcm: "I dey send your recording…", yo: "Mo ń fi ohùn yín ránṣẹ́…", ig: "Ana m ezipu ndekọ gị…", ha: "Ina aika nadinka…" },
  "voice.allowMic": { en: "Allow microphone access to talk to {name}…", pcm: "Allow microphone make you fit talk to {name}…", yo: "Ẹ fàyè gba gbohùngbohùn kí ẹ lè bá {name} sọ̀rọ̀…" },

  // Live Agent mode
  "live.title": { en: "Live", pcm: "Live", yo: "Live", ig: "Live", ha: "Live" },
  "live.greet.morning": { en: "Good morning! I'm ready. What are we working on today?", pcm: "Good morning o! I don ready. Wetin we dey do today?", yo: "Ẹ káàárọ̀! Mo ti ṣetán. Kí ni a ó ṣe lónìí?" },
  "live.greet.afternoon": { en: "Good afternoon! I'm ready. What are we working on?", pcm: "Good afternoon! I don ready. Wetin we dey do?", yo: "Ẹ káàsán! Mo ti ṣetán. Kí ni a ó ṣe?" },
  "live.greet.evening": { en: "Good evening! I'm ready. What are we working on?", pcm: "Good evening! I don ready. Wetin we dey do?", yo: "Ẹ kú alẹ́! Mo ti ṣetán. Kí ni a ó ṣe?" },
  "live.pause": { en: "Pause", pcm: "Pause", yo: "Dádúró", ig: "Kwụsịtụ", ha: "Dakata" },
  "live.resume": { en: "Resume", pcm: "Continue", yo: "Tẹ̀síwájú", ig: "Gaa n'ihu", ha: "Ci gaba" },
  "live.end": { en: "End", pcm: "End am", yo: "Parí", ig: "Kwụsị", ha: "Kammala" },
  "live.type": { en: "Type", pcm: "Type", yo: "Kọ", ig: "Dee", ha: "Rubuta" },
  "live.micOn": { en: "Microphone on — listening for your voice", pcm: "Microphone dey on — I dey listen for your voice", yo: "Gbohùngbohùn wà ní títàn — mo ń gbọ́ ohùn yín", ig: "Igwe okwu na-arụ ọrụ — ana m ege ntị olu gị", ha: "Makirofo a kunne — ina sauraron muryarka" },
  "live.paused": { en: "Paused — microphone off", pcm: "I don pause — microphone don off", yo: "Mo ti dádúró — gbohùngbohùn ti pa", ig: "Akwụsịtụla — igwe okwu agbanyụọla", ha: "An dakata — makirofo a kashe" },
  "live.youSaid": { en: "You", pcm: "You", yo: "Ẹ̀yin", ig: "Gị", ha: "Kai" },
  "live.privacy": { en: "Audio stays on this device until you finish a sentence. Nothing is recorded in the background.", pcm: "Your voice no dey leave this phone until you finish talk. Nothing dey record for background.", yo: "Ohùn yín kò ní kúrò lórí ẹ̀rọ yìí títí ẹ ó fi parí gbólóhùn. Kò sí ohun tí a ń gbà sílẹ̀ ní ìkọ̀kọ̀." },

  // Settings
  "settings.title": { en: "Settings", pcm: "Settings", yo: "Ètò", ig: "Ntọala", ha: "Saituna" },
  "settings.save": { en: "Save", pcm: "Save", yo: "Fi pamọ́", ig: "Chekwaa", ha: "Ajiye" },
  "settings.replyIgHa": { en: "Igbo and Hausa (beta): {name} can listen, but can't reply in them yet.", pcm: "Igbo and Hausa (beta): {name} fit listen, but e never fit reply for dem yet.", yo: "Igbo àti Hausa (beta): {name} lè gbọ́ wọn, ṣùgbọ́n kò tíì lè fèsì ní wọn." },
  "settings.saved": { en: "Saved", pcm: "E don save", yo: "Ó ti wà ní ìpamọ́", ig: "Echekwara", ha: "An ajiye" },
  "settings.offline": { en: "Saved on this device. It will sync when you're online.", pcm: "E don save for this phone. E go sync when network dey.", yo: "Ó wà ní ìpamọ́ lórí ẹ̀rọ yìí. Yóò bá àkọọ́lẹ̀ yín mu nígbà tí ẹ bá wà lórí ayélujára." },
  "settings.languages": { en: "Languages", pcm: "Languages", yo: "Àwọn èdè", ig: "Asụsụ", ha: "Harsuna" },
  "settings.uiLanguage": { en: "App language", pcm: "App language", yo: "Èdè ìṣàfilọ́lẹ̀", ig: "Asụsụ ngwa", ha: "Harshen manhaja" },
  "settings.uiLanguageHelp": { en: "Menus, buttons and messages.", pcm: "Menu, button and messages.", yo: "Àkójọ, bọ́tìnnì àti ìfiránṣẹ́." },
  "settings.replyLanguage": { en: "{name}'s reply language", pcm: "Language wey {name} go take reply", yo: "Èdè tí {name} fi ń dáhùn" },
  "settings.replyLanguageHelp": { en: "Used for new conversations. Customer names never change it.", pcm: "E dey work for new chat. Customer name no dey change am.", yo: "Fún ìjíròrò tuntun. Orúkọ oníbàárà kò lè yí i padà." },
  "settings.replyAuto": { en: "Automatic (from your first clear message)", pcm: "Automatic (from your first clear message)", yo: "Láìfọwọ́yí (láti ìfiránṣẹ́ àkọ́kọ́ tó ṣe kedere)" },
  "settings.applyNow": { en: "Use in this chat now", pcm: "Use am for this chat now", yo: "Lò ó nínú ìjíròrò yìí báyìí" },
  "settings.speechRecognition": { en: "Speech recognition", pcm: "Voice recognition", yo: "Ìdámọ̀ ohùn" },
  "settings.speechRecognitionValue": { en: "Automatic, multilingual: {name} identifies the language and may re-check Nigerian speech with a specialist model.", pcm: "Automatic: {name} go know the language, e fit use Naija speech model check am again.", yo: "Láìfọwọ́yí: {name} máa mọ èdè náà, ó sì lè lo ẹ̀rọ ohùn Nàìjíríà láti tún un ṣàyẹ̀wò." },
  "settings.voiceOutput": { en: "Spoken replies", pcm: "Voice reply", yo: "Ìdáhùn ohùn" },
  "settings.voiceAuto": { en: "After voice requests", pcm: "After voice request", yo: "Lẹ́yìn ìbéèrè ohùn" },
  "settings.voiceOn": { en: "Always", pcm: "Every time", yo: "Nígbà gbogbo" },
  "settings.voiceOff": { en: "Off", pcm: "Off", yo: "Pa á" },
  "settings.assistant": { en: "Assistant", pcm: "Assistant", yo: "Olùrànlọ́wọ́" },
  "settings.assistantName": { en: "Name", pcm: "Name", yo: "Orúkọ" },
  "settings.assistantNameHelp": { en: "Only the name changes. Languages, voice, tools and your records stay the same.", pcm: "Na only the name go change. Language, voice and your records no go change.", yo: "Orúkọ nìkan ló máa yí padà. Èdè, ohùn àti àkọsílẹ̀ yín kò ní yí padà." },
  "settings.nameInvalid": { en: "Use 1–24 letters (spaces, . ' - allowed).", pcm: "Use 1–24 letters.", yo: "Lo lẹ́tà 1–24." },
  "settings.listening": { en: "Listening", pcm: "Listening", yo: "Gbígbọ́" },
  "settings.endpointing": { en: "Wait after you stop speaking", pcm: "How long I go wait after you stop talk", yo: "Ìgbà tí màá dúró lẹ́yìn tí ẹ bá dákẹ́" },
  "settings.adaptive": { en: "Learned from your pauses: {samples} recordings measured. Currently waiting {ms} seconds.", pcm: "I don learn from how you dey pause: {samples} recordings. I dey wait {ms} seconds now.", yo: "Mo ti kọ́ láti inú bí ẹ ṣe ń dákẹ́: gbígbàsílẹ̀ {samples}. Mò ń dúró fún ìṣẹ́jú-àáyá {ms} báyìí." },
  "settings.adaptiveLearning": { en: "Still learning: {samples} of {min} recordings needed before anything changes. Waiting {ms} seconds.", pcm: "I still dey learn: {samples} of {min} recordings before anything go change. I dey wait {ms} seconds.", yo: "Mo ṣì ń kọ́: gbígbàsílẹ̀ {samples} nínú {min} kí nǹkan tó yí padà. Mò ń dúró fún ìṣẹ́jú-àáyá {ms}." },
  "settings.shorter": { en: "Shorter", pcm: "Shorter", yo: "Kúrú" },
  "settings.longer": { en: "Longer", pcm: "Longer", yo: "Gùn" },
  "settings.resetAdaptive": { en: "Reset learning", pcm: "Reset learning", yo: "Tún ẹ̀kọ́ ṣe" },
  "settings.showWelcome": { en: "Show the welcome screen again", pcm: "Show the welcome screen again", yo: "Tún ojú-ìkíni hàn" },
  "settings.betaNote": { en: "Igbo, Hausa and Pidgin are in beta. Translations need review by native speakers; some screens stay in English.", pcm: "Igbo, Hausa and Pidgin still dey beta. Native speakers never check the translation; some page still dey English.", yo: "Igbo, Hausa àti Pidgin wà ní beta. Àwọn tó gbọ́ èdè náà ní láti ṣàyẹ̀wò ìtumọ̀; àwọn ojú-ewé kan ṣì wà ní Gẹ̀ẹ́sì." },
  "live.sleeping": { en: "Sleeping — say “{phrase}” or tap me", pcm: "I dey sleep — talk “{phrase}” or tap me", yo: "Mo ń sùn — ẹ sọ “{phrase}” tàbí ẹ tẹ̀ mí" },
  "live.sleepingNoWake": { en: "Sleeping — tap me to wake", pcm: "I dey sleep — tap me make I wake", yo: "Mo ń sùn — ẹ tẹ̀ mí kí n jí" },
  "live.micWakeOnly": { en: "Mic on — listening only for “{phrase}”, on this device", pcm: "Mic dey on — I dey listen only for “{phrase}”, for this device", yo: "Gbohùngbohùn wà ní títàn — “{phrase}” nìkan ni mò ń gbọ́, lórí ẹ̀rọ yìí" },
  "live.micOff": { en: "Microphone off", pcm: "Microphone don off", yo: "Gbohùngbohùn ti pa" },
  "live.sleep": { en: "Sleep", pcm: "Sleep", yo: "Sùn" },
  "live.wake": { en: "Wake", pcm: "Wake", yo: "Jí" },
  "live.wakeTip": { en: "Set up a wake phrase in Settings to wake {name} by voice.", pcm: "Set wake phrase for Settings make you fit wake {name} with your voice.", yo: "Ẹ ṣètò gbólóhùn ìjí nínú Ètò láti fi ohùn jí {name}." },
  "wake.micDisconnected": { en: "The microphone disconnected, so I can't hear the wake phrase. Reconnect it, or tap to wake instead.", pcm: "The microphone don disconnect, so I no fit hear the wake phrase. Connect am again, or tap make I wake.", yo: "Gbohùngbohùn ti ya kúrò, nítorí náà n kò lè gbọ́ gbólóhùn ìjí. Ẹ tún un so, tàbí kí ẹ tẹ̀ láti jí mi." },
  "wake.engineError": { en: "The wake phrase couldn't start on this device. Tap to wake instead.", pcm: "Wake phrase no fit start for this device. Tap make I wake.", yo: "Gbólóhùn ìjí kò lè bẹ̀rẹ̀ lórí ẹ̀rọ yìí. Ẹ tẹ̀ láti jí mi." },
  "devices.micGone": { en: "Your chosen microphone isn't connected — using the default one.", pcm: "The microphone wey you choose no connect — I dey use the default one.", yo: "Gbohùngbohùn tí ẹ yàn kò sopọ̀ — mò ń lo èyí tí ó wà tẹ́lẹ̀." },
  "devices.speakerGone": { en: "Your chosen speaker isn't connected — using the default one.", pcm: "The speaker wey you choose no connect — I dey use the default one.", yo: "Agbọ́rọ̀sọ tí ẹ yàn kò sopọ̀ — mò ń lo èyí tí ó wà tẹ́lẹ̀." },
  "chat.queued": { en: "Waiting — sends after the current request", pcm: "E dey wait — e go send after this one", yo: "Ó ń dúró — yóò lọ lẹ́yìn èyí tó ń lọ lọ́wọ́" },
  "settings.micDenied": { en: "Microphone access is blocked. Allow it in your browser's site settings, then try again.", pcm: "Microphone access don block. Allow am for your browser site settings, then try again.", yo: "A ti dí gbohùngbohùn. Ẹ fàyè gbà á nínú ètò aṣàwákiri, lẹ́yìn náà ẹ tún gbìyànjú." },
  "settings.live": { en: "Live Mode", pcm: "Live Mode", yo: "Live Mode" },
  "settings.sleepAfter": { en: "Sleep after no activity", pcm: "Sleep when nothing dey happen for", yo: "Sùn lẹ́yìn àìsí iṣẹ́ fún" },
  "settings.sleepHelp": { en: "{name} never sleeps while working on a request or waiting for your confirmation.", pcm: "{name} no dey sleep when e dey do work or e dey wait make you confirm.", yo: "{name} kì í sùn nígbà tí ó ń ṣiṣẹ́ tàbí tí ó ń dúró de ìjẹ́rìísí yín." },
  "settings.minutes": { en: "{n} min", pcm: "{n} min", yo: "ìṣẹ́jú {n}" },
  "settings.never": { en: "Never", pcm: "Never", yo: "Rárá" },
  "settings.wake": { en: "Wake phrase", pcm: "Wake phrase", yo: "Gbólóhùn ìjí" },
  "settings.wakeHelp": { en: "Say it to wake {name} from sleep. It is recognised on this device only: your recordings are discarded, never uploaded.", pcm: "Talk am make {name} wake from sleep. Na only this device dey hear am: we no dey keep or send your recording.", yo: "Ẹ sọ ọ́ láti jí {name}. Ẹ̀rọ yìí nìkan ló ń dá a mọ̀: a kì í tọ́jú tàbí fi ohùn yín ránṣẹ́." },
  "settings.wakePhrase": { en: "Phrase", pcm: "Phrase", yo: "Gbólóhùn" },
  "settings.wakeSetup": { en: "Set up wake phrase", pcm: "Set wake phrase", yo: "Ṣètò gbólóhùn ìjí" },
  "settings.wakeRedo": { en: "Record again", pcm: "Record am again", yo: "Tún gbà sílẹ̀" },
  "settings.wakeDelete": { en: "Remove", pcm: "Remove am", yo: "Yọ ọ́ kúrò" },
  "settings.wakeReady": { en: "Ready on this device: “{phrase}”", pcm: "E don ready for this device: “{phrase}”", yo: "Ó ti ṣetán lórí ẹ̀rọ yìí: “{phrase}”" },
  "settings.wakeNone": { en: "Not set up on this device", pcm: "E never set for this device", yo: "A kò tíì ṣètò rẹ̀ lórí ẹ̀rọ yìí" },
  "settings.wakeSay": { en: "Say “{phrase}” — {i} of {n}", pcm: "Talk “{phrase}” — {i} of {n}", yo: "Ẹ sọ “{phrase}” — {i} nínú {n}" },
  "settings.wakeLoading": { en: "Preparing the voice engine (first time only)…", pcm: "I dey prepare the voice engine (only first time)…", yo: "Mò ń pèsè ẹ̀rọ ohùn (ìgbà àkọ́kọ́ nìkan)…" },
  "settings.wakeNoSpeech": { en: "I didn't hear it. Try again, a little closer to the microphone.", pcm: "I no hear am. Try again, come near the microphone small.", yo: "Mi ò gbọ́ ọ. Ẹ tún gbìyànjú, ẹ súnmọ́ gbohùngbohùn díẹ̀." },
  "settings.wakeInconsistent": { en: "Recording {i} sounded different from the others. Say it once more.", pcm: "Recording {i} no sound like the others. Talk am one more time.", yo: "Gbígbàsílẹ̀ {i} yàtọ̀ sí àwọn yòókù. Ẹ tún sọ ọ́ lẹ́ẹ̀kan sí i." },
  "settings.wakeTest": { en: "Test: say the phrase now", pcm: "Test am: talk the phrase now", yo: "Ìdánwò: ẹ sọ gbólóhùn náà báyìí" },
  "settings.wakeHeard": { en: "Heard it", pcm: "I hear am", yo: "Mo gbọ́ ọ" },
  "settings.wakeNotHeard": { en: "That didn't match. Try again, or record again.", pcm: "E no match. Try again, or record am again.", yo: "Kò bá a mu. Ẹ tún gbìyànjú, tàbí ẹ tún gbà á sílẹ̀." },
  "settings.wakeTips": { en: "Use the same microphone you'll use in Live Mode, and say it the way you normally would.", pcm: "Use the same microphone wey you go use for Live Mode, and talk am like you dey normally talk.", yo: "Ẹ lo gbohùngbohùn kan náà tí ẹ máa lò ní Live Mode, kí ẹ sì sọ ọ́ bí ẹ ṣe máa ń sọ." },
  "settings.sensitivity": { en: "Wake sensitivity", pcm: "How quick e go wake", yo: "Bí ó ṣe máa yára jí" },
  "settings.sensStrict": { en: "Fewer mistakes", pcm: "Less mistake", yo: "Àṣìṣe díẹ̀" },
  "settings.sensBalanced": { en: "Balanced", pcm: "Balanced", yo: "Àárín" },
  "settings.sensRelaxed": { en: "More responsive", pcm: "Quick to wake", yo: "Yára jí" },
  "settings.devices": { en: "Microphone and speaker", pcm: "Microphone and speaker", yo: "Gbohùngbohùn àti agbọ́rọ̀sọ" },
  "settings.mic": { en: "Microphone", pcm: "Microphone", yo: "Gbohùngbohùn" },
  "settings.speaker": { en: "Speaker", pcm: "Speaker", yo: "Agbọ́rọ̀sọ" },
  "settings.systemDefault": { en: "System default", pcm: "System default", yo: "Ti ẹ̀rọ" },
  "settings.devicesHelp": { en: "Headsets, earphones and USB microphones work. Saved on this device only.", pcm: "Headset, earpiece and USB microphone dey work. E dey save for this device only.", yo: "Agbekọ́rí àti gbohùngbohùn USB ń ṣiṣẹ́. A tọ́jú rẹ̀ sórí ẹ̀rọ yìí nìkan." },
  "settings.devicesNeedMic": { en: "Allow the microphone to see device names.", pcm: "Allow microphone make you see device names.", yo: "Ẹ fàyè gba gbohùngbohùn láti rí orúkọ ẹ̀rọ." },
  "settings.allowMic": { en: "Allow microphone", pcm: "Allow microphone", yo: "Fàyè gba gbohùngbohùn" },
  "settings.speakerUnsupported": { en: "This browser always plays through the system's default speaker.", pcm: "This browser dey always use the system default speaker.", yo: "Aṣàwákiri yìí máa ń lo agbọ́rọ̀sọ ti ẹ̀rọ nígbà gbogbo." },
} satisfies Record<string, Entry>;

export type StringKey = keyof typeof STRINGS;
export type Vars = Record<string, string | number>;

export function translate(lang: UiLang, key: StringKey, vars: Vars = {}): string {
  const e = STRINGS[key] as Entry;
  const raw = (lang !== "en" ? e[lang] : undefined) ?? e.en;
  return raw.replace(/\{(\w+)\}/g, (_, k: string) => (k in vars ? String(vars[k]) : `{${k}}`));
}

/** Keys with no text in `lang` (they show in English). Used by tests and the settings note. */
export function missingKeys(lang: UiLang): StringKey[] {
  if (lang === "en") return [];
  return (Object.keys(STRINGS) as StringKey[]).filter((k) => !(STRINGS[k] as Entry)[lang]);
}
