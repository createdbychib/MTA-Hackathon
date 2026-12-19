"use client";

// Buyer–Seller Interpreter (Prototype 1.5): English ⇄ Yoruba at the counter on ONE phone.
// Honest scope: each phrase is recorded or typed, then translated (request/response — not live
// streaming). Nothing here creates a sale, debt or payment: it's translation only, kept in its own
// conversation. "Make a sale draft" hands the English wording to Muyiwa, which still has to prepare
// and confirm a record the normal way. Translations come from the AI service; confidence is the
// model's own estimate, so a doubtful one says so and can be corrected by typing what was said.

import { useCallback, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { ArrowRight, FilePlus2, Keyboard, Loader2, Mic, PencilLine, Send, Square, Volume2 } from "lucide-react";
import { callMuyiwa, useMuyiwa } from "@/components/muyiwa/muyiwa-provider";
import { usePrefs } from "@/components/prefs/prefs-provider";
import { playCue } from "@/lib/audio/cues";
import { cn } from "@/lib/utils";
import type { StoredMessage } from "@/types/muyiwa";

type Dir = "auto" | "en_yo" | "yo_en";
const LANG_NAME = { en: "English", yo: "Yoruba" } as const;
const MAX_MS = 30_000;

function pickMime(): string | null {
  if (typeof MediaRecorder === "undefined") return null;
  return ["audio/webm;codecs=opus", "audio/webm", "audio/mp4"].find((t) => MediaRecorder.isTypeSupported(t)) ?? null;
}

/** Turn pairs (what was said + its translation) from stored messages; superseded ones are hidden. */
export function turnsOf(messages: StoredMessage[]) {
  const replaced = new Set<string>();
  for (const x of messages) if (x.role === "assistant" && x.structured_data?.interp?.supersedes) replaced.add(x.structured_data.interp.supersedes);
  return messages.filter((x) => x.role === "assistant" && x.structured_data?.interp && !replaced.has(x.id));
}

export function Interpreter({ initialConversationId, initialMessages }: { initialConversationId: string | null; initialMessages: StoredMessage[] }) {
  const router = useRouter();
  const m = useMuyiwa();
  const { prefs, update } = usePrefs();
  const dir = prefs.interpreterDirection;
  const [conv, setConv] = useState<string | null>(initialConversationId);
  const [messages, setMessages] = useState<StoredMessage[]>(initialMessages);
  const [busy, setBusy] = useState<null | "hearing" | "translating">(null);
  const [error, setError] = useState<string | null>(null);
  const [recording, setRecording] = useState<null | { side: Dir; startedAt: number }>(null);
  const [text, setText] = useState("");
  const [fixing, setFixing] = useState<{ id: string; text: string } | null>(null);
  const recRef = useRef<{ rec: MediaRecorder; chunks: Blob[]; stream: MediaStream; timer: ReturnType<typeof setTimeout>; side: Dir } | null>(null);
  const endRef = useRef<HTMLDivElement>(null);
  const turns = turnsOf(messages);

  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: "smooth", block: "end" });
  }, [messages.length, busy]);
  useEffect(() => {
    return () => {
      recRef.current?.stream.getTracks().forEach((t) => t.stop());
    };
  }, []);

  const apply = useCallback((res: Awaited<ReturnType<typeof callMuyiwa>>) => {
    setBusy(null);
    if (!res.ok) {
      setError(res.message);
      playCue("problem");
      return false;
    }
    const d = res.data as unknown as { conversation_id: string; messages: StoredMessage[] };
    setConv(d.conversation_id);
    setMessages((prev) => [...prev, ...d.messages.filter((n) => !prev.some((p) => p.id === n.id))]);
    return true;
  }, []);

  async function sendTyped(value: string, side: Dir, corrects?: string) {
    const t = value.trim();
    if (!t) return;
    setError(null);
    setBusy("translating");
    const ok = apply(await callMuyiwa({ action: "interpret", conversation_id: conv, direction: side, text: t, ...(corrects ? { corrects_message_id: corrects } : {}) }));
    if (ok) { setText(""); setFixing(null); }
  }

  async function startRecording(side: Dir) {
    setError(null);
    const mime = pickMime();
    if (!mime || !navigator.mediaDevices?.getUserMedia) return setError("This browser can't record. Type the phrase instead.");
    try {
      m.stopSpeaking();
      const stream = await navigator.mediaDevices.getUserMedia({ audio: prefs.micDeviceId ? { deviceId: { exact: prefs.micDeviceId } } : true });
      const rec = new MediaRecorder(stream, { mimeType: mime });
      const chunks: Blob[] = [];
      rec.ondataavailable = (e) => e.data.size && chunks.push(e.data);
      rec.onstop = () => void finish(chunks, mime, side, startedAt);
      const startedAt = Date.now();
      rec.start();
      const timer = setTimeout(() => stopRecording(), MAX_MS);
      recRef.current = { rec, chunks, stream, timer, side };
      setRecording({ side, startedAt });
      playCue("ready");
    } catch {
      setError("Microphone access was blocked. Allow it in the browser, or type the phrase.");
    }
  }
  function stopRecording() {
    const r = recRef.current;
    if (!r) return;
    clearTimeout(r.timer);
    if (r.rec.state !== "inactive") r.rec.stop();
    r.stream.getTracks().forEach((t) => t.stop());
    recRef.current = null;
    setRecording(null);
  }
  async function finish(chunks: Blob[], mime: string, side: Dir, startedAt: number) {
    const blob = new Blob(chunks, { type: mime });
    const ms = Date.now() - startedAt;
    if (ms < 500 || blob.size < 800) return setError("That was too short. Hold the button and speak, then tap again to finish.");
    setBusy("hearing");
    const form = new FormData();
    form.set("action", "interpret");
    form.set("direction", side);
    if (conv) form.set("conversation_id", conv);
    form.set("client_turn_id", crypto.randomUUID());
    form.set("duration_ms", String(ms));
    form.set("audio", new File([blob], `turn.${mime.includes("mp4") ? "m4a" : "webm"}`, { type: mime.split(";")[0] }));
    apply(await callMuyiwa(form));
  }

  function deviceVoice(t: string, lang: "en" | "yo") {
    try {
      const u = new SpeechSynthesisUtterance(t);
      u.lang = lang === "yo" ? "yo-NG" : "en-NG";
      window.speechSynthesis.cancel();
      window.speechSynthesis.speak(u);
    } catch { /* no device voice */ }
  }

  const dirButtons: { id: Dir; label: string }[] = [{ id: "auto", label: "Auto-detect" }, { id: "en_yo", label: "English → Yoruba" }, { id: "yo_en", label: "Yoruba → English" }];
  const idle = !busy && !recording;

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="shrink-0 border-b border-line bg-surface px-4 py-3">
        <div className="mx-auto max-w-2xl">
          <div className="flex items-baseline justify-between">
            <h1 className="text-[15px] font-semibold text-ink">Interpreter</h1>
            <button type="button" onClick={() => { setConv(null); setMessages([]); }} className="text-xs text-ink-muted hover:text-ink">New session</button>
          </div>
          <div className="mt-2 grid grid-cols-3 gap-1 rounded-xl bg-canvas p-1" role="group" aria-label="Direction">
            {dirButtons.map((b) => (
              <button key={b.id} type="button" aria-pressed={dir === b.id} onClick={() => update({ interpreterDirection: b.id })} className={cn("h-9 rounded-lg px-1 text-[12.5px] font-medium transition-colors", dir === b.id ? "bg-surface text-ink shadow-sm" : "text-ink-muted")}>
                {b.label}
              </button>
            ))}
          </div>
          <p className="mt-1.5 text-[11px] text-ink-subtle">Translation only — nothing is recorded as a sale or payment.</p>
        </div>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto px-4 py-4">
        <div className="mx-auto max-w-2xl space-y-3">
          {turns.length === 0 && !busy && (
            <div className="rounded-2xl border border-dashed border-line p-5 text-center text-sm text-ink-muted">
              Pass the phone back and forth. Tap <b>English</b> or <b>Yoruba</b>, speak, tap again — Muyiwa translates, shows both, and can say it aloud.
            </div>
          )}
          {turns.map((x) => {
            const i = x.structured_data!.interp!;
            const mine = i.from === "en";
            return (
              <article key={x.id} className={cn("max-w-[88%] rounded-2xl border p-3.5", mine ? "mr-auto border-line bg-surface" : "ml-auto border-brand-200 bg-brand-50")}>
                <p className="flex items-center gap-1.5 text-[11px] font-medium uppercase tracking-wide text-ink-subtle">
                  {LANG_NAME[i.from]} <ArrowRight className="h-3 w-3" aria-hidden /> {LANG_NAME[i.to]}
                  {i.direction === "auto" && <span className="font-normal normal-case">· detected</span>}
                  {i.corrected && <span className="font-normal normal-case">· corrected</span>}
                </p>
                <p className="mt-1 text-[13px] text-ink-muted">“{i.original}”</p>
                <p className="mt-1.5 text-[19px] font-semibold leading-snug text-ink" lang={i.to === "yo" ? "yo" : "en"}>{x.content}</p>
                {i.confidence !== "high" && <p className="mt-1.5 text-xs text-warning-700">{i.confidence === "low" ? "I'm not sure I heard that right — check the original and fix it if needed." : "Check the original wording — I'm fairly but not fully sure."}</p>}
                <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
                  <button type="button" onClick={() => m.replay(x.id)} className="inline-flex h-9 items-center gap-1.5 rounded-full bg-ink px-3.5 text-[13px] font-medium text-white active:scale-[0.97]">
                    <Volume2 className="h-4 w-4" aria-hidden /> Play
                  </button>
                  <button type="button" onClick={() => deviceVoice(x.content, i.to)} className="inline-flex h-9 items-center rounded-full border border-line px-3 text-xs text-ink-muted hover:bg-canvas" title="Uses your phone's own voice. Yoruba may not be installed.">Device voice</button>
                  <button type="button" onClick={() => setFixing({ id: x.id, text: i.original })} className="inline-flex h-9 items-center gap-1 rounded-full border border-line px-3 text-xs text-ink-muted hover:bg-canvas"><PencilLine className="h-3.5 w-3.5" aria-hidden />Fix</button>
                  <button type="button" onClick={() => { router.push("/assistant"); void m.sendText(`Draft only, do not save yet: ${i.from === "en" ? i.original : x.content}`); }} className="inline-flex h-9 items-center gap-1 rounded-full border border-line px-3 text-xs text-ink-muted hover:bg-canvas"><FilePlus2 className="h-3.5 w-3.5" aria-hidden />Sale draft</button>
                </div>
                {m.speaker.notice?.messageId === x.id && <p className="mt-1.5 text-xs text-warning-700">{m.speaker.notice.text} Try “Device voice”, or read it from the screen.</p>}
              </article>
            );
          })}
          {busy && (
            <p className="flex items-center gap-2 text-sm text-ink-muted" role="status" aria-live="polite">
              <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> {busy === "hearing" ? "Listening back to what was said…" : "Translating…"}
            </p>
          )}
          {error && <p className="rounded-xl bg-danger-50 p-3 text-sm text-danger-700" role="alert">{error}</p>}
          <div ref={endRef} />
        </div>
      </div>

      <div className="shrink-0 border-t border-line bg-surface px-4 pb-3 pt-3">
        <div className="mx-auto max-w-2xl space-y-2.5">
          {fixing && (
            <form onSubmit={(e) => { e.preventDefault(); void sendTyped(fixing.text, dir === "auto" ? "auto" : dir, fixing.id); }} className="flex gap-2">
              <input autoFocus value={fixing.text} onChange={(e) => setFixing({ ...fixing, text: e.target.value })} aria-label="What was actually said" className="h-11 min-w-0 flex-1 rounded-xl border border-line bg-canvas px-3 text-[15px]" />
              <button type="submit" disabled={!idle} className="h-11 rounded-xl bg-brand-600 px-4 text-sm font-medium text-white disabled:opacity-50">Re-translate</button>
              <button type="button" onClick={() => setFixing(null)} className="h-11 rounded-xl px-2 text-sm text-ink-muted">Cancel</button>
            </form>
          )}
          <div className="grid grid-cols-2 gap-2.5">
            {([["en_yo", "English"], ["yo_en", "Yoruba"]] as const).map(([side, label]) => {
              const on = recording?.side === side;
              return (
                <button
                  key={side}
                  type="button"
                  disabled={(!idle && !on) || false}
                  onClick={() => (on ? stopRecording() : void startRecording(dir === "auto" ? "auto" : side))}
                  aria-pressed={on}
                  className={cn("flex h-16 items-center justify-center gap-2.5 rounded-2xl text-[16px] font-semibold text-white transition-transform active:scale-[0.97] disabled:opacity-50", on ? "bg-danger-600" : side === "en_yo" ? "bg-ink" : "bg-brand-600")}
                >
                  {on ? <Square className="h-5 w-5 fill-current" aria-hidden /> : <Mic className="h-5 w-5" aria-hidden />}
                  {on ? "Tap to finish" : `${label} speaks`}
                </button>
              );
            })}
          </div>
          <form onSubmit={(e) => { e.preventDefault(); void sendTyped(text, dir); }} className="flex items-center gap-2">
            <Keyboard className="h-4 w-4 shrink-0 text-ink-subtle" aria-hidden />
            <input value={text} onChange={(e) => setText(e.target.value)} placeholder={dir === "yo_en" ? "Tẹ ọ̀rọ̀ Yorùbá síbí…" : "Or type what was said…"} aria-label="Type a phrase to translate" className="h-11 min-w-0 flex-1 rounded-xl border border-line bg-canvas px-3 text-[15px]" />
            <button type="submit" disabled={!idle || !text.trim()} aria-label="Translate" className="flex h-11 w-11 items-center justify-center rounded-xl bg-brand-600 text-white disabled:opacity-40"><Send className="h-4 w-4" aria-hidden /></button>
          </form>
        </div>
      </div>
    </div>
  );
}
