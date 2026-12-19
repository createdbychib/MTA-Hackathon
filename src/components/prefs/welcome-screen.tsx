"use client";

// First-visit welcome: "Hello" in each supported language, crossfading slowly
// enough to read, then the language list. The choice sets the APP's interface
// language only — the assistant's reply language, speech recognition and voice
// output are separate settings (Settings page), so choosing Yoruba here does
// not force Yoruba replies or Yoruba recognition.

import { useEffect, useRef, useState } from "react";
import { Check } from "lucide-react";
import { translate, UI_LANGUAGE_NAMES, type UiLang } from "@/lib/i18n/strings";
import { cn } from "@/lib/utils";

const SEQUENCE: UiLang[] = ["en", "yo", "ha", "ig", "pcm"];
const HOLD_MS = 2800;

type Option = { id: string; ui: UiLang; label: string; sub: string; beta: boolean };
const OPTIONS: Option[] = [
  { id: "en", ui: "en", label: "English", sub: "English", beta: false },
  { id: "en-NG", ui: "en", label: "Nigerian English", sub: "English interface", beta: false },
  { id: "yo", ui: "yo", label: "Yorùbá", sub: "Yoruba", beta: false },
  { id: "ha", ui: "ha", label: "Hausa", sub: "Hausa", beta: true },
  { id: "ig", ui: "ig", label: "Igbo", sub: "Igbo", beta: true },
  { id: "pcm", ui: "pcm", label: "Naija Pidgin", sub: "Nigerian Pidgin", beta: true },
];

export function WelcomeScreen({ initial, onDone }: { initial: UiLang; onDone(lang: UiLang): void }) {
  const [step, setStep] = useState(0);
  const [prev, setPrev] = useState<number | null>(null);
  const [chosen, setChosen] = useState<string | null>(null);
  const continueRef = useRef<HTMLButtonElement>(null);
  const picked = OPTIONS.find((o) => o.id === chosen) ?? null;
  // Once a language is chosen, the greeting settles on it (no more cycling).
  const lang: UiLang = picked ? picked.ui : SEQUENCE[step];

  useEffect(() => {
    if (picked) return;
    const id = window.setInterval(() => {
      setStep((s) => {
        setPrev(s);
        return (s + 1) % SEQUENCE.length;
      });
    }, HOLD_MS);
    return () => window.clearInterval(id);
  }, [picked]);

  useEffect(() => {
    if (picked) continueRef.current?.focus({ preventScroll: true });
  }, [picked]);

  const prevLang = prev !== null && !picked ? SEQUENCE[prev] : null;

  return (
    <div role="dialog" aria-modal="true" aria-labelledby="welcome-title" className="wl fixed inset-0 z-[100] flex flex-col overflow-y-auto bg-[#f7f8f6]">
      <div className="mx-auto flex w-full max-w-md flex-1 flex-col px-6 pt-[calc(1.5rem+env(safe-area-inset-top))] sm:pt-[calc(3rem+env(safe-area-inset-top))]">
        <div className="flex items-center gap-2.5">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src="/agent/muyiwa-96.webp" alt="" width={40} height={40} className="h-10 w-10" />
          <span className="text-sm font-semibold tracking-tight text-ink">MTA</span>
        </div>

        {/* The greeting: two stacked layers crossfade so text never flashes. */}
        <div className="relative mt-8 h-[7.5rem] sm:mt-12 sm:h-[8.5rem]" aria-live="polite">
          {prevLang && (
            <div key={`out-${prev}`} className="wl-out absolute inset-0" aria-hidden>
              <Greeting lang={prevLang} />
            </div>
          )}
          <div key={picked ? `pick-${lang}` : `in-${step}`} className="wl-in absolute inset-0">
            <Greeting lang={lang} titleId="welcome-title" />
          </div>
        </div>

        <ul role="radiogroup" aria-label="Language" className="mt-4 space-y-2 pb-4">
          {OPTIONS.map((o) => {
            const on = chosen === o.id;
            const speaking = !picked && SEQUENCE[step] === o.ui && o.id !== "en-NG";
            return (
              <li key={o.id}>
                <button
                  type="button"
                  role="radio"
                  aria-checked={on}
                  onClick={() => setChosen(o.id)}
                  className={cn(
                    "flex w-full items-center gap-3 rounded-2xl border px-4 py-3 text-left transition-[border-color,background-color,transform] duration-150 active:scale-[0.985]",
                    on ? "border-brand-600 bg-brand-50" : "border-line bg-surface hover:border-line-strong",
                  )}
                >
                  <span className="min-w-0 flex-1">
                    <span className={cn("block text-[17px] font-semibold tracking-[-0.01em] transition-colors duration-500", on ? "text-brand-700" : speaking ? "text-ink" : "text-ink")}>
                      {o.label}
                      {o.beta && <span className="ml-2 rounded-md bg-warning-50 px-1.5 py-0.5 align-middle text-[10px] font-semibold tracking-wide text-warning-700">BETA</span>}
                    </span>
                    <span className="block text-[13px] text-ink-muted">{o.sub}</span>
                  </span>
                  <span
                    aria-hidden
                    className={cn("flex h-6 w-6 items-center justify-center rounded-full border transition-colors", on ? "border-brand-600 bg-brand-600 text-white" : speaking ? "border-brand-500" : "border-line-strong")}
                  >
                    {on && <Check className="h-3.5 w-3.5" strokeWidth={3} />}
                  </span>
                </button>
              </li>
            );
          })}
        </ul>

        {/* Translucent bottom bar: Continue is always reachable; the list scrolls beneath it. */}
        <div className="sticky bottom-0 -mx-6 mt-auto border-t border-black/[0.04] bg-[#f7f8f6]/85 px-6 pb-[calc(1rem+env(safe-area-inset-bottom))] pt-3 backdrop-blur-xl supports-[backdrop-filter]:bg-[#f7f8f6]/70">
          {picked && picked.beta && <p className="mb-2 text-center text-xs text-warning-700">{translate(picked.ui, "welcome.beta")}</p>}
          <p className="mb-3 text-center text-xs leading-relaxed text-ink-muted">{translate(picked?.ui ?? initial, "welcome.note", { name: "Muyiwa" })}</p>
          <button
            ref={continueRef}
            type="button"
            disabled={!picked}
            onClick={() => picked && onDone(picked.ui)}
            className="h-12 w-full rounded-2xl bg-brand-600 text-[16px] font-semibold text-white transition-[background-color,opacity,transform] duration-150 hover:bg-brand-700 active:scale-[0.985] disabled:opacity-40"
          >
            {translate(picked?.ui ?? "en", "welcome.continue")}
          </button>
        </div>
      </div>
    </div>
  );
}

function Greeting({ lang, titleId }: { lang: UiLang; titleId?: string }) {
  return (
    <div lang={lang === "pcm" ? "pcm" : lang}>
      <h1 id={titleId} className="text-[2.75rem] font-semibold leading-[1.02] tracking-[-0.035em] text-ink sm:text-[3.25rem]">
        {translate(lang, "welcome.hello")}
      </h1>
      <p className="mt-3 text-[1.25rem] leading-snug tracking-[-0.01em] text-ink-muted">{translate(lang, "welcome.prompt")}</p>
      <p className="mt-1 text-xs font-medium uppercase tracking-[0.08em] text-ink-subtle">{UI_LANGUAGE_NAMES[lang].english}</p>
    </div>
  );
}
