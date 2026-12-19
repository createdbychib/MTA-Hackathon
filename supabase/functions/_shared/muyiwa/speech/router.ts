// Adaptive speech routing for one completed voice turn.
//
//   recording ─► Gemini pass 1 (transcript + interpretation + language ID)
//                  │
//                  ├─ keep (standard English, Pidgin, mixed, unknown, or no reason to re-check)
//                  │     → 1 Gemini call in total; the first interpretation is reused
//                  │
//                  └─ specialist (Nigerian English, Yoruba, Igbo, Hausa, or a suspect name)
//                        → NaijaLLM transcribes the SAME recording (once, no retry)
//                        → Gemini pass 2 interprets that transcript (text only)
//                        → the two hearings are reconciled (money/quantity/name rules)
//                        → 2 Gemini calls + 1 NaijaLLM call
//
// Any specialist or pass-2 failure falls back to pass 1, which is already valid,
// so routing can make a turn better but never makes it fail.
import { ExtractionError, validateExtraction } from "../schema.ts";
import type { ProgressSink } from "../progress.ts";
import type { CustomerRow, Extraction, IntentProvider, ProviderRequest } from "../types.ts";
import { effectiveVariety, type LanguageId } from "./language-detector.ts";
import { assertNaijaCode, LANGUAGE_REGISTRY, type SpeechVariety } from "./language-registry.ts";
import { assessName, type NameEvidence } from "./name-intelligence.ts";
import { reconcileExtractions, wordErrorRate } from "./transcription-quality.ts";
import type { RecordedAudio, RouteDecision, RoutingConfig, SttProvider } from "./types.ts";

export type RouteInputs = {
  variety: SpeechVariety;
  name: NameEvidence;
  /** Gemini listed the customer name among words it may have misheard (a hint, not a probability). */
  nameFlagged: boolean;
  durationMs: number;
  mimeType: string;
  specialistAvailable: boolean;
};

/** Pure, deterministic routing decision. */
export function decideRoute(input: RouteInputs, cfg: RoutingConfig): RouteDecision {
  const entry = LANGUAGE_REGISTRY[input.variety];
  const policy = cfg.policies[input.variety];
  const gemini = (...reasons: string[]): RouteDecision => ({ route: entry.route, variety: input.variety, provider: "gemini", code: null, reasons });

  // Independent evidence that the heard name may be wrong: it is not a registered
  // customer but sounds like one, or Gemini itself doubted a name nobody has.
  const suspect = input.name.status === "suspect" || (input.nameFlagged && input.name.status === "new");
  const wanted = policy === "always" || (policy === "on_evidence" && suspect);
  if (!wanted) return gemini(policy === "never" ? (suspect ? "name_suspect_no_specialist" : "no_specialist") : "no_evidence");
  if (!entry.code) return gemini("no_specialist");
  if (!input.specialistAvailable) return gemini("specialist_not_configured");
  if (input.durationMs > cfg.specialistMaxMs) return gemini("too_long_for_specialist");
  if (!cfg.specialistMimeTypes.includes(input.mimeType)) return gemini("format_not_accepted");
  return {
    route: entry.route,
    variety: input.variety,
    provider: "naijallm",
    code: assertNaijaCode(entry.code),
    reasons: [policy === "always" ? "policy_always" : "name_suspect"],
  };
}

export type FirstPass = { transcript: string; extraction: Extraction; language: LanguageId };
export type RoutedTurn = {
  transcript: string;
  extraction: Extraction;
  /** Extra lines for the confirmation card (conflicting hearings). */
  notes: string[];
  decision: RouteDecision;
  /** Who produced the final transcript (NaijaLLM output must carry its attribution). */
  transcriptProvider: "gemini" | "naijallm";
  geminiCalls: number;
  specialistCalls: number;
};

export type RouteContext = {
  first: FirstPass;
  audio: RecordedAudio;
  provider: IntentProvider;
  /** Context for pass 2 (same history/draft/pending as pass 1). */
  context: Omit<ProviderRequest, "message" | "audio">;
  customers: () => Promise<CustomerRow[]>;
  stt: SttProvider | null;
  config: RoutingConfig;
  progress: ProgressSink;
  metric: Record<string, string | number | boolean | null>;
};

export async function routeVoiceTurn(ctx: RouteContext): Promise<RoutedTurn> {
  const { first, metric, progress } = ctx;
  const variety = effectiveVariety(first.language, ctx.config.codeSwitch);
  const nameFlagged = first.language.uncertain.some((u) => u.kind === "name");
  metric.lang_primary = first.language.primary;
  metric.lang_variety = variety;
  metric.code_switching = first.language.code_switching;
  metric.uncertain = first.language.uncertain.length;

  // Names are checked against the trader's own customers before deciding — only
  // when there is a name, and only where the decision depends on it.
  let customers: CustomerRow[] | null = null;
  const loadCustomers = async () => (customers ??= await ctx.customers());
  let name: NameEvidence = { status: "none" };
  if (first.extraction.customer_name && ctx.config.policies[variety] !== "always") {
    progress.emit("resolving_entities", "names");
    name = assessName(first.extraction.customer_name, await loadCustomers());
  }
  metric.name_evidence = name.status;

  const decision = decideRoute(
    { variety, name, nameFlagged, durationMs: ctx.audio.durationMs, mimeType: ctx.audio.mimeType, specialistAvailable: ctx.stt !== null },
    ctx.config,
  );
  metric.route = decision.route;
  metric.stt_provider = decision.provider;
  metric.route_reason = decision.reasons.join("+");

  const keep = (reason?: string): RoutedTurn => {
    if (reason) metric.fallback = reason;
    return { transcript: first.transcript, extraction: first.extraction, notes: [], decision, transcriptProvider: "gemini", geminiCalls: 1, specialistCalls: decision.provider === "naijallm" ? 1 : 0 };
  };
  if (decision.provider === "gemini" || !ctx.stt || !decision.code) return keep();

  // ── Specialist transcription of the same recording ──────────────────────
  progress.emit("interpreting", "select_provider");
  progress.emit("interpreting", "specialist");
  const stt = await ctx.stt.transcribe(ctx.audio, decision.code);
  metric.stt_ms = stt.ok ? stt.ms : null;
  if (!stt.ok) return keep(`specialist_${stt.error}`);
  const specialistText = stt.text.replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim().slice(0, 1000);
  if (!specialistText) return keep("specialist_empty");
  metric.transcript_disagreement = Math.round(wordErrorRate(first.transcript, specialistText) * 100) / 100;

  // ── Gemini pass 2: interpret the specialist transcript (text only) ─────
  progress.emit("interpreting", "transcript");
  metric.inferences = 2; // counted before the call, so an error after it is still counted
  const t0 = Date.now();
  const res = await ctx.provider.extract({ ...ctx.context, message: specialistText, transcriptSource: "specialist" });
  metric.llm2_ms = Date.now() - t0;
  if (!res.ok) return { ...keep(`reinterpret_${res.error}`), geminiCalls: 2, specialistCalls: 1 };
  let second: Extraction;
  try {
    second = validateExtraction(res.raw);
  } catch (e) {
    if (!(e instanceof ExtractionError)) throw e;
    return { ...keep("reinterpret_malformed"), geminiCalls: 2, specialistCalls: 1 };
  }

  const anyName = second.customer_name || first.extraction.customer_name;
  const rec = reconcileExtractions(second, first.extraction, anyName ? await loadCustomers() : []);
  metric.conflicts = rec.conflicts.join("+") || null;
  return { transcript: specialistText, extraction: rec.extraction, notes: rec.notes, decision, transcriptProvider: "naijallm", geminiCalls: 2, specialistCalls: 1 };
}
