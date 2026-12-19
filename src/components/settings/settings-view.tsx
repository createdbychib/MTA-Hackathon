"use client";

// Settings. The four language settings are deliberately separate:
//   app language (interface) · assistant reply language · speech recognition · spoken replies.
// Choosing one never changes another. Everything here is a preference; none of it
// changes what the trader is allowed to see or do.

import { useState } from "react";
import { Check, RotateCcw } from "lucide-react";
import { usePrefs } from "@/components/prefs/prefs-provider";
import { useMuyiwa } from "@/components/muyiwa/muyiwa-provider";
import { AgentIdentity } from "@/components/muyiwa/agent-identity";
import { UI_LANGUAGE_NAMES, UI_LANGUAGES, type UiLang } from "@/lib/i18n/strings";
import { validAssistantName, type ReplyLanguage } from "@/lib/prefs/local";
import { ADAPTIVE_BOUNDS, DEFAULT_PROFILE, MIN_SAMPLES, silenceMs, withOffset } from "@/lib/voice/adaptive";
import { cn } from "@/lib/utils";
import { LiveSettings } from "@/components/settings/live-settings";
import { AgentSettings } from "@/components/settings/agent-settings";

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="rounded-2xl border border-line bg-surface">
      <h2 className="border-b border-line px-5 py-3 text-[13px] font-semibold uppercase tracking-[0.06em] text-ink-subtle">{title}</h2>
      <div className="divide-y divide-line">{children}</div>
    </section>
  );
}

function Row({ label, help, children }: { label: string; help?: string; children: React.ReactNode }) {
  return (
    <div className="flex flex-col gap-3 px-5 py-4 sm:flex-row sm:items-start sm:justify-between">
      <div className="min-w-0 sm:max-w-[45%]">
        <p className="text-[15px] font-medium text-ink">{label}</p>
        {help && <p className="mt-0.5 text-[13px] leading-snug text-ink-muted">{help}</p>}
      </div>
      <div className="sm:w-[55%]">{children}</div>
    </div>
  );
}

function Segmented<T extends string>({ value, options, onChange, label }: { value: T; options: { id: T; label: string; badge?: string }[]; onChange(v: T): void; label: string }) {
  return (
    <div role="radiogroup" aria-label={label} className="flex flex-wrap gap-1.5">
      {options.map((o) => (
        <button
          key={o.id}
          type="button"
          role="radio"
          aria-checked={value === o.id}
          onClick={() => onChange(o.id)}
          className={cn(
            "rounded-xl border px-3 py-2 text-[14px] font-medium transition-[background-color,border-color,transform] duration-150 active:scale-[0.97]",
            value === o.id ? "border-brand-600 bg-brand-50 text-brand-700" : "border-line bg-surface text-ink hover:border-line-strong",
          )}
        >
          {o.label}
          {o.badge && <span className="ml-1.5 rounded bg-warning-50 px-1 py-0.5 text-[10px] font-semibold text-warning-700">{o.badge}</span>}
        </button>
      ))}
    </div>
  );
}

export function SettingsView() {
  const { prefs, update, t, sync, showWelcome } = usePrefs();
  const m = useMuyiwa();
  const [name, setName] = useState(prefs.assistantName);
  const validName = validAssistantName(name);
  const p = prefs.vadProfile;
  const waitS = (silenceMs(p) / 1000).toFixed(1);

  return (
    <div className="mx-auto w-full max-w-3xl space-y-5 px-4 py-6 md:px-8 md:py-8">
      <div className="flex items-end justify-between gap-3">
        <h1 className="text-[1.75rem] font-semibold tracking-[-0.025em] text-ink">{t("settings.title")}</h1>
        <p className="text-xs text-ink-subtle" aria-live="polite">
          {sync === "saved" ? (
            <span className="inline-flex items-center gap-1"><Check className="h-3.5 w-3.5 text-brand-600" aria-hidden />{t("settings.saved")}</span>
          ) : sync === "offline" || sync === "local" ? t("settings.offline") : "…"}
        </p>
      </div>

      <Section title={t("settings.assistant")}>
        <Row label={t("settings.assistantName")} help={t("settings.assistantNameHelp")}>
          <form
            className="flex items-center gap-3"
            onSubmit={(e) => {
              e.preventDefault();
              if (validName) update({ assistantName: validName });
            }}
          >
            <AgentIdentity agent={m.agent} name={prefs.assistantName} size={44} />
            <input
              value={name}
              onChange={(e) => setName(e.target.value)}
              maxLength={24}
              aria-invalid={!validName}
              aria-describedby="name-help"
              className="h-11 min-w-0 flex-1 rounded-xl border border-line-strong px-3 text-[15px] focus:border-brand-500 focus:outline-none focus:ring-2 focus:ring-brand-500/20"
            />
            <button type="submit" disabled={!validName || validName === prefs.assistantName} className="h-11 rounded-xl bg-brand-600 px-4 text-[14px] font-semibold text-white disabled:opacity-40">
              {t("settings.save")}
            </button>
          </form>
          {!validName && <p id="name-help" className="mt-1.5 text-xs text-danger-700">{t("settings.nameInvalid")}</p>}
        </Row>
      </Section>

      <Section title={t("settings.languages")}>
        <Row label={t("settings.uiLanguage")} help={t("settings.uiLanguageHelp")}>
          <Segmented<UiLang>
            label={t("settings.uiLanguage")}
            value={prefs.uiLanguage}
            onChange={(v) => update({ uiLanguage: v })}
            options={UI_LANGUAGES.map((l) => ({ id: l, label: UI_LANGUAGE_NAMES[l].native, badge: UI_LANGUAGE_NAMES[l].beta ? "BETA" : undefined }))}
          />
        </Row>
        <Row label={t("settings.replyLanguage")} help={t("settings.replyLanguageHelp")}>
          <Segmented<ReplyLanguage>
            label={t("settings.replyLanguage")}
            value={prefs.replyLanguage}
            onChange={(v) => update({ replyLanguage: v })}
            options={[
              { id: "auto", label: t("settings.replyAuto") },
              { id: "en", label: "English" },
              { id: "yo", label: "Yorùbá" },
              { id: "pcm", label: "Pidgin", badge: "BETA" },
            ]}
          />
          <p className="mt-2 text-xs text-ink-muted">{t("settings.replyIgHa")}</p>
          {prefs.replyLanguage !== "auto" && m.replyLanguage !== prefs.replyLanguage && (
            <button
              type="button"
              disabled={m.agent.busy || !m.configured}
              onClick={() => void m.sendText({ en: "Please speak English from now on", pcm: "Please speak Pidgin from now on", yo: "Please speak Yoruba from now on" }[prefs.replyLanguage as "en" | "pcm" | "yo"])}
              className="mt-2 text-[13px] font-medium text-brand-700 hover:underline disabled:opacity-50"
            >
              {t("settings.applyNow")}
            </button>
          )}
        </Row>
        <Row label={t("settings.speechRecognition")}>
          <p className="text-[14px] leading-snug text-ink">{t("settings.speechRecognitionValue")}</p>
        </Row>
        <Row label={t("settings.voiceOutput")}>
          <Segmented<"auto" | "on" | "off">
            label={t("settings.voiceOutput")}
            value={prefs.voiceReplies}
            onChange={(v) => m.setVoiceReplies(v)}
            options={[
              { id: "auto", label: t("settings.voiceAuto") },
              { id: "on", label: t("settings.voiceOn") },
              { id: "off", label: t("settings.voiceOff") },
            ]}
          />
        </Row>
        <p className="px-5 py-3 text-xs leading-snug text-ink-muted">{t("settings.betaNote")}</p>
      </Section>

      <Section title={t("settings.listening")}>
        <Row
          label={t("settings.endpointing")}
          help={
            p.samples >= MIN_SAMPLES
              ? t("settings.adaptive", { samples: p.samples, ms: waitS })
              : t("settings.adaptiveLearning", { samples: p.samples, min: MIN_SAMPLES, ms: waitS })
          }
        >
          <div className="flex items-center gap-3">
            <span className="text-xs text-ink-muted">{t("settings.shorter")}</span>
            <input
              type="range"
              min={ADAPTIVE_BOUNDS.minOffset}
              max={ADAPTIVE_BOUNDS.maxOffset}
              step={100}
              value={p.offsetMs}
              onChange={(e) => update({ vadProfile: withOffset(p, Number(e.target.value)) })}
              aria-label={t("settings.endpointing")}
              aria-valuetext={`${waitS} s`}
              className="flex-1 accent-[var(--color-brand-600)]"
            />
            <span className="text-xs text-ink-muted">{t("settings.longer")}</span>
            <span className="w-12 text-right font-mono text-sm tabular-nums text-ink">{waitS}s</span>
          </div>
          <button type="button" onClick={() => update({ vadProfile: { ...DEFAULT_PROFILE } })} className="mt-3 inline-flex items-center gap-1.5 text-[13px] font-medium text-ink-muted hover:text-ink">
            <RotateCcw className="h-3.5 w-3.5" aria-hidden /> {t("settings.resetAdaptive")}
          </button>
        </Row>
      </Section>

      <AgentSettings Section={Section} Row={Row} Segmented={Segmented as never} />
      <LiveSettings Section={Section} Row={Row} Segmented={Segmented} />

      <button type="button" onClick={showWelcome} className="text-[13px] font-medium text-brand-700 hover:underline">
        {t("settings.showWelcome")}
      </button>
    </div>
  );
}
