// Supabase Edge Function: Muyiwa.
// POST JSON      { action: "message", conversation_id?, text, client_turn_id? }
// POST JSON      { action: "confirm" | "cancel", conversation_id, operation_id, client_turn_id? }
// POST JSON      { action: "interpret", conversation_id?, direction, text, corrects_message_id? }  → Buyer–Seller Interpreter turn (voice: multipart action=interpret)
// POST JSON      { action: "speak", message_id, pace? }  → audio bytes (text-to-speech of a stored reply)
// POST multipart { action: "voice", conversation_id?, client_turn_id, duration_ms, audio }
//   One completed recording = one request = one Gemini call (see engine.handleVoice).
//   The audio is held in memory only for that call; it is never stored.
// Secrets: GEMINI_API_KEY (required), GEMINI_MODEL (optional), LIVE_INFO_ENABLED (optional; default on: Muyiwa looks up current information with Gemini Search; "false" turns it off), ALLOWED_ORIGIN (recommended),
//          GEMINI_TTS_MODEL, GEMINI_TTS_VOICE, TTS_LANGUAGES (optional, default "en").
// Speech routing (optional, default off): SPEECH_ROUTING=on, SPEECH_ROUTE_POLICY, SPEECH_CODESWITCH,
//          NAIJA_ASR_KEY, NAIJA_ASR_TIMEOUT_SECONDS, NAIJA_ASR_PER_MINUTE, NAIJA_ASR_MAX_SECONDS,
//          NAIJA_ASR_FORMATS (see docs/SPEECH_ROUTING.md).
// TTS_PROVIDERS (default "gemini"; "gemini,naijallm" adds NaijaLLM TTS as fallback/Yoruba voice),
// LANGUAGE_AUTO_SWITCH (default off; see docs/LANGUAGE.md).
// Provider routing (Prototype 1.3, optional): GROQ_API_KEY + GROQ_MODEL, GROQ_STT_MODEL, OPENROUTER_API_KEY + OPENROUTER_MODEL,
//          AI_COST_POLICY (free_only | budgeted), OPENROUTER_BUDGET_USD, OPENROUTER_BUDGET_EXPIRES_AT, AI_PROVIDER_ORDER
//          (see docs/PROTOTYPE_1_3_1_4.md). With none set, Gemini alone answers, exactly as before.
// Interrupts: when the browser aborts a request, req.signal stops the model call and nothing new is stored.
// SUPABASE_URL / SUPABASE_ANON_KEY / SUPABASE_SERVICE_ROLE_KEY are provided by Supabase.
import { createClient } from "@supabase/supabase-js";
import { GeminiSpeechProvider } from "../_shared/muyiwa/gemini-tts.ts";
import { handleSpeak, parseSpeakRequest, parseSpeechLanguages, type SpeakRequest } from "../_shared/muyiwa/speech.ts";
import { parseVoiceRequest, toBase64, type VoiceRequest } from "../_shared/muyiwa/audio.ts";
import { handleInterpret, parseInterpretRequest, type InterpretRequest } from "../_shared/muyiwa/interpreter.ts";
import { handleDecision, handleMessage, handleResumeTask, handleVoice, parseRequest, RequestError, type MuyiwaRequest } from "../_shared/muyiwa/engine.ts";
import { routerFromEnv } from "../_shared/muyiwa/providers/config.ts";
import { PostgresProviderLedger } from "../_shared/muyiwa/providers/ledger.ts";
import { routingConfigFromEnv } from "../_shared/muyiwa/speech/config.ts";
import { createSpecialistStt } from "../_shared/muyiwa/speech/naijallm-stt.ts";
import { NaijaLlmSpeechProvider, speechProvidersFrom } from "../_shared/muyiwa/speech/naijallm-tts.ts";
import { SupabaseStore } from "./store.ts";

const MAX_BODY_BYTES = 8 * 1024;

function corsHeaders(): Record<string, string> {
  return {
    "Access-Control-Allow-Origin": Deno.env.get("ALLOWED_ORIGIN") ?? "*",
    "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    Vary: "Origin",
  };
}

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { ...corsHeaders(), "Content-Type": "application/json" } });
}

function requiredEnv(name: string): string {
  const v = Deno.env.get(name);
  if (!v) throw new Error(`missing env ${name}`);
  return v;
}

const noSession = { auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false } };

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders() });
  if (req.method !== "POST") return json(405, { error: "Method not allowed." });

  let stage = "start";
  try {
    const jwt = (req.headers.get("Authorization") ?? "").replace(/^Bearer\s+/i, "");
    if (!jwt) return json(401, { error: "Please sign in." });

    stage = "env";
    const url = requiredEnv("SUPABASE_URL");
    const userClient = createClient(url, requiredEnv("SUPABASE_ANON_KEY"), {
      ...noSession,
      global: { headers: { Authorization: `Bearer ${jwt}` } },
    });
    stage = "auth";
    const { data: auth, error: authError } = await userClient.auth.getUser(jwt);
    if (authError || !auth.user) return json(401, { error: "Your session has ended. Please sign in again." });

    stage = "membership";
    // Business comes from the database membership — never from the request.
    const { data: membership } = await userClient
      .from("business_members")
      .select("business_id")
      .eq("user_id", auth.user.id)
      .order("created_at", { ascending: true })
      .limit(1)
      .maybeSingle();
    if (!membership) return json(403, { error: "Set up your business first." });

    stage = "body";
    // Body is read only after the caller is authenticated and has a business.
    let body: MuyiwaRequest | VoiceRequest | SpeakRequest | InterpretRequest;
    if ((req.headers.get("content-type") ?? "").toLowerCase().startsWith("multipart/form-data")) {
      body = await parseVoiceRequest(req); // size-capped while reading; MIME + magic bytes + duration checked
    } else {
      const raw = await req.text();
      if (raw.length > MAX_BODY_BYTES) return json(413, { error: "Request too large." });
      let parsed: unknown = null;
      try {
        parsed = JSON.parse(raw);
      } catch {
        /* handled by parseRequest */
      }
      const action = typeof parsed === "object" && parsed !== null ? (parsed as Record<string, unknown>).action : null;
      body =
        action === "speak"
          ? parseSpeakRequest(parsed as Record<string, unknown>)
          : action === "interpret"
            ? parseInterpretRequest(parsed as Record<string, unknown>)
            : parseRequest(parsed);
    }

    stage = "service_env";
    const serviceClient = createClient(url, requiredEnv("SUPABASE_SERVICE_ROLE_KEY"), noSession);
    const store = new SupabaseStore(userClient, serviceClient, membership.business_id, auth.user.id);
    // Metrics only: no message text, names or amounts are logged.
    const log = (m: Record<string, unknown>) => console.log(JSON.stringify(m));

    stage = "handler";
    if (body.action === "speak") {
      // Speech synthesis of an already stored reply: never an interpretation call.
      // Gemini TTS first (unchanged). TTS_PROVIDERS=gemini,naijallm adds NaijaLLM as a fallback voice
      // (and the only one for Yoruba). Default: Gemini only.
      const naijaKey = Deno.env.get("NAIJA_ASR_KEY");
      const tts = speechProvidersFrom(Deno.env.get("TTS_PROVIDERS"), {
        gemini: () =>
          new GeminiSpeechProvider(Deno.env.get("GEMINI_API_KEY"), {
            model: Deno.env.get("GEMINI_TTS_MODEL") || undefined,
            voice: Deno.env.get("GEMINI_TTS_VOICE") || undefined,
          }),
        naijallm: () => (naijaKey ? new NaijaLlmSpeechProvider({ key: naijaKey }) : null),
      });
      const out = await handleSpeak(store, tts, body, { languages: parseSpeechLanguages(Deno.env.get("TTS_LANGUAGES")), log });
      if (out.kind === "unavailable") return json(out.status, { error: out.message, code: out.code });
      return new Response(out.audio as unknown as BodyInit, {
        status: 200,
        headers: { ...corsHeaders(), "Content-Type": out.mimeType, "Cache-Control": "private, max-age=3600" },
      });
    }
    // Reply language is locked to the conversation; LANGUAGE_AUTO_SWITCH=on lets a long, clear
    // message in another supported language switch it. Explicit requests always work.
    const language = { autoSwitch: (Deno.env.get("LANGUAGE_AUTO_SWITCH") ?? "").toLowerCase() === "on" };
    // Live information (weather, prices, news) is ON by default so Muyiwa can answer everyday questions; set
    // LIVE_INFO_ENABLED=false to turn it off. It reuses GEMINI_API_KEY server-side; a failed lookup says so honestly.
    const liveInfo = (Deno.env.get("LIVE_INFO_ENABLED") ?? "true").toLowerCase() !== "false";
    const env = (n: string) => Deno.env.get(n);
    // One router per request (circuit-breaker state is shared per instance and through Postgres).
    const provider = routerFromEnv(env, new PostgresProviderLedger(store.serviceRpc), log);
    const signal = req.signal;
    // Buyer–Seller Interpreter (typed/corrected phrase, or a recording). Translation only: never touches records.
    const interpreter = { interpret: (i: Parameters<NonNullable<typeof provider.interpret>>[0]) => (provider.interpret ? provider.interpret(i) : Promise.resolve({ ok: false as const, error: "not_configured" as const })) };
    if (body.action === "interpret") {
      return json(200, await handleInterpret(store, interpreter, body, { signal, log }));
    }
    if (body.action === "voice" && body.interpret) {
      const audio = { mimeType: body.mime_type, base64: toBase64(body.audio), durationMs: body.duration_ms };
      return json(200, await handleInterpret(store, interpreter, { conversation_id: body.conversation_id, direction: body.interpret.direction, text: null, audio }, { signal, log }));
    }
    if (body.action === "message" || body.action === "voice") {
      if (body.action === "voice") {
        const config = routingConfigFromEnv(env);
        const routing = config.enabled ? { config, stt: createSpecialistStt(env, log) } : undefined;
        return json(200, await handleVoice(store, provider, body, { log, routing, language, liveInfo, signal }));
      }
      return json(200, await handleMessage(store, provider, body, { log, language, liveInfo, signal }));
    }
    if (body.action === "resume_task") {
      return json(200, await handleResumeTask(store, provider, body, { log, signal }));
    }
    return json(200, await handleDecision(store, body, { log }));
  } catch (e) {
    if (e instanceof RequestError) return json(e.status, { error: e.message });
    // Diagnostics only: stage, error type and a short message. Never request text, names or amounts.
    const msg = String((e as Error)?.message ?? "").slice(0, 160);
    console.error(JSON.stringify({ evt: "muyiwa_error", stage, name: (e as Error)?.name ?? "unknown", msg }));
    return json(500, { error: "Something went wrong. Nothing was saved." });
  }
});
