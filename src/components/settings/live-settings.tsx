"use client";

// Live Mode settings: sleep timer, the local wake phrase (enrollment, test,
// sensitivity) and audio devices. The wake model and device choices stay in
// this browser; the sleep timer and sensitivity sync with the account.

import { useCallback, useEffect, useRef, useState } from "react";
import { Check, Loader2, Mic, Trash2, X } from "lucide-react";
import { usePrefs } from "@/components/prefs/prefs-provider";
import { useMuyiwa } from "@/components/muyiwa/muyiwa-provider";
import { SLEEP_OPTIONS, type SleepAfter } from "@/lib/voice/live";
import { enroll, MIN_SAMPLES, scoreEmbedded, segmentEmbedding } from "@/lib/voice/wake";
import {
  canChooseOutput,
  deleteWakeModel,
  listAudioDevices,
  loadWakeEngine,
  openSampleRecorder,
  saveWakeModel,
  SENSITIVITY_FACTOR,
  type AudioDevice,
  type SampleRecorder,
  type WakeSensitivity,
} from "@/lib/voice/wake-runtime";
import { cn } from "@/lib/utils";

type Props = {
  Section: (p: { title: string; children: React.ReactNode }) => React.ReactNode;
  Row: (p: { label: string; help?: string; children: React.ReactNode }) => React.ReactNode;
  Segmented: <T extends string>(p: { value: T; options: { id: T; label: string }[]; onChange(v: T): void; label: string }) => React.ReactNode;
};

type Enroll =
  | { step: "idle" }
  | { step: "loading" }
  | { step: "recording"; i: number; note: string | null; level: number }
  | { step: "saving" }
  | { step: "testing"; result: "listening" | "heard" | "missed" }
  | { step: "error"; message: string };

export function LiveSettings({ Section, Row, Segmented }: Props) {
  const { prefs, update, t, userId } = usePrefs();
  const m = useMuyiwa();
  const [phrase, setPhrase] = useState(() => m.wakeModel?.phrase ?? `Hey ${prefs.assistantName}`);
  const [en, setEn] = useState<Enroll>({ step: "idle" });
  const rec = useRef<SampleRecorder | null>(null);
  const cancelled = useRef(false);

  useEffect(() => () => {
    cancelled.current = true;
    rec.current?.stop();
  }, []);

  const stop = useCallback(() => {
    cancelled.current = true;
    rec.current?.stop();
    rec.current = null;
    setEn({ step: "idle" });
  }, []);

  /** Records 3 samples (re-asking for a missed or odd one), then builds and saves the model. */
  const start = useCallback(async () => {
    cancelled.current = false;
    setEn({ step: "loading" });
    try {
      const run = await loadWakeEngine();
      rec.current = await openSampleRecorder(prefs.micDeviceId);
      const samples: Float32Array[] = [];
      let note: string | null = null;
      for (let tries = 0; samples.length < MIN_SAMPLES && tries < 8 && !cancelled.current; tries++) {
        setEn({ step: "recording", i: samples.length + 1, note, level: 0 });
        const s = await rec.current.next(8000);
        if (cancelled.current) return;
        if (!s) {
          note = t("settings.wakeNoSpeech");
          continue;
        }
        samples.push(s);
        note = null;
        if (samples.length === MIN_SAMPLES) {
          setEn({ step: "saving" });
          const r = await enroll(run, phrase, samples);
          if (r.ok) break;
          // Drop only the problem recording and ask for it again.
          const bad = r.sample ?? samples.length - 1;
          samples.splice(bad, 1);
          note = r.error === "inconsistent" ? t("settings.wakeInconsistent", { i: bad + 1 }) : t("settings.wakeNoSpeech");
        }
      }
      if (cancelled.current) return;
      const r = samples.length >= MIN_SAMPLES ? await enroll(run, phrase, samples) : null;
      if (!r?.ok) {
        rec.current?.stop();
        rec.current = null;
        setEn({ step: "error", message: t("settings.wakeNoSpeech") });
        return;
      }
      saveWakeModel(userId, r.model);
      m.setWakeModel(r.model);
      // Straight into a test, with the same microphone still open.
      setEn({ step: "testing", result: "listening" });
      const threshold = r.model.threshold * SENSITIVITY_FACTOR[prefs.wakeSensitivity];
      for (let k = 0; k < 3 && !cancelled.current; k++) {
        const s = await rec.current?.next(10_000);
        if (!s || cancelled.current) break;
        const score = scoreEmbedded(r.model, await segmentEmbedding(run, s));
        setEn({ step: "testing", result: score < threshold ? "heard" : "missed" });
        if (score < threshold) break;
      }
      rec.current?.stop();
      rec.current = null;
    } catch (e) {
      rec.current?.stop();
      rec.current = null;
      const name = (e as { name?: string })?.name;
      setEn({ step: "error", message: name === "NotAllowedError" ? t("settings.micDenied") : t("wake.engineError") });
    }
  }, [m, phrase, prefs.micDeviceId, prefs.wakeSensitivity, t, userId]);

  // Show the live microphone level while recording a sample.
  useEffect(() => {
    if (en.step !== "recording") return;
    const h = setInterval(() => setEn((s) => (s.step === "recording" ? { ...s, level: rec.current?.level() ?? 0 } : s)), 80);
    return () => clearInterval(h);
  }, [en.step]);

  const remove = () => {
    deleteWakeModel(userId);
    m.setWakeModel(null);
    setEn({ step: "idle" });
  };

  // ── Devices ────────────────────────────────────────────────────────────
  const [devices, setDevices] = useState<AudioDevice[]>([]);
  // Browser capability: read after mount so server and client render the same HTML.
  const [outputSelectable, setOutputSelectable] = useState(false);
  useEffect(() => setOutputSelectable(canChooseOutput()), []);
  const refresh = useCallback(() => {
    void listAudioDevices().then(setDevices).catch(() => setDevices([]));
  }, []);
  useEffect(() => {
    refresh();
    navigator.mediaDevices?.addEventListener?.("devicechange", refresh);
    return () => navigator.mediaDevices?.removeEventListener?.("devicechange", refresh);
  }, [refresh]);
  const mics = devices.filter((d) => d.kind === "audioinput");
  const speakers = devices.filter((d) => d.kind === "audiooutput");
  const labelled = devices.some((d) => d.label);
  const allowMic = async () => {
    try {
      const s = await navigator.mediaDevices.getUserMedia({ audio: true });
      s.getTracks().forEach((tr) => tr.stop()); // only to reveal device names
    } catch {
      /* declined: names stay hidden */
    }
    refresh();
  };

  const busy = en.step !== "idle" && en.step !== "error" && !(en.step === "testing" && en.result !== "listening");
  const sleepLabel = (s: SleepAfter) => (s === "never" ? t("settings.never") : t("settings.minutes", { n: s }));

  return (
    <>
      <Section title={t("settings.live")}>
        <Row label={t("settings.sleepAfter")} help={t("settings.sleepHelp")}>
          <Segmented<string> value={String(prefs.sleepAfter)} options={SLEEP_OPTIONS.map((s) => ({ id: String(s), label: sleepLabel(s) }))} onChange={(v) => update({ sleepAfter: v === "never" ? "never" : (Number(v) as SleepAfter) })} label={t("settings.sleepAfter")} />
        </Row>

        <Row label={t("settings.wake")} help={t("settings.wakeHelp")}>
          <div className="space-y-3">
            <p className={cn("inline-flex items-center gap-1.5 text-[14px] font-medium", m.wakeModel ? "text-brand-700" : "text-ink-muted")}>
              {m.wakeModel ? <Check className="h-4 w-4" aria-hidden /> : null}
              {m.wakeModel ? t("settings.wakeReady", { phrase: m.wakeModel.phrase }) : t("settings.wakeNone")}
            </p>

            {(en.step === "idle" || en.step === "error") && (
              <div className="flex flex-wrap items-end gap-2">
                <label className="flex flex-col gap-1 text-[13px] text-ink-muted">
                  {t("settings.wakePhrase")}
                  <input
                    value={phrase}
                    onChange={(e) => setPhrase(e.target.value.slice(0, 40))}
                    className="h-10 w-48 rounded-xl border border-line bg-canvas px-3 text-[15px] text-ink focus:border-brand-500 focus:outline-none focus:ring-2 focus:ring-brand-500/20"
                  />
                </label>
                <button type="button" onClick={start} disabled={!phrase.trim()} className="inline-flex h-10 items-center gap-1.5 rounded-xl bg-ink px-3.5 text-[14px] font-semibold text-white transition-transform active:scale-[0.97] disabled:opacity-40">
                  <Mic className="h-4 w-4" aria-hidden />
                  {m.wakeModel ? t("settings.wakeRedo") : t("settings.wakeSetup")}
                </button>
                {m.wakeModel && (
                  <button type="button" onClick={remove} className="inline-flex h-10 items-center gap-1.5 rounded-xl border border-line px-3 text-[14px] font-medium text-ink-muted hover:text-ink">
                    <Trash2 className="h-4 w-4" aria-hidden />
                    {t("settings.wakeDelete")}
                  </button>
                )}
              </div>
            )}

            {en.step === "loading" && (
              <p className="inline-flex items-center gap-2 text-[14px] text-ink-muted" aria-live="polite">
                <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> {t("settings.wakeLoading")}
              </p>
            )}
            {en.step === "recording" && (
              <div className="rounded-xl border border-brand-200 bg-brand-50 p-3" aria-live="polite">
                <p className="text-[15px] font-semibold text-brand-800">{t("settings.wakeSay", { phrase, i: en.i, n: MIN_SAMPLES })}</p>
                <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-brand-100" aria-hidden>
                  <div className="h-full rounded-full bg-brand-600 transition-[width] duration-75" style={{ width: `${Math.round(en.level * 100)}%` }} />
                </div>
                {en.note && <p className="mt-2 text-[13px] text-warning-700">{en.note}</p>}
                <p className="mt-2 text-[12px] text-ink-muted">{t("settings.wakeTips")}</p>
              </div>
            )}
            {en.step === "saving" && <Loader2 className="h-4 w-4 animate-spin text-ink-muted" aria-label="…" />}
            {en.step === "testing" && (
              <p className={cn("text-[14px] font-medium", en.result === "heard" ? "text-brand-700" : en.result === "missed" ? "text-warning-700" : "text-ink")} aria-live="polite">
                {en.result === "listening" ? t("settings.wakeTest") : en.result === "heard" ? `✓ ${t("settings.wakeHeard")}` : t("settings.wakeNotHeard")}
              </p>
            )}
            {en.step === "error" && <p className="text-[13px] text-danger-700">{en.message}</p>}
            {busy && (
              <button type="button" onClick={stop} className="inline-flex items-center gap-1 text-[13px] font-medium text-ink-muted hover:text-ink">
                <X className="h-3.5 w-3.5" aria-hidden /> {t("voice.cancel")}
              </button>
            )}
          </div>
        </Row>

        <Row label={t("settings.sensitivity")}>
          <Segmented<WakeSensitivity>
            value={prefs.wakeSensitivity}
            options={[
              { id: "strict", label: t("settings.sensStrict") },
              { id: "balanced", label: t("settings.sensBalanced") },
              { id: "relaxed", label: t("settings.sensRelaxed") },
            ]}
            onChange={(v) => update({ wakeSensitivity: v })}
            label={t("settings.sensitivity")}
          />
        </Row>
      </Section>

      <Section title={t("settings.devices")}>
        <Row label={t("settings.mic")} help={t("settings.devicesHelp")}>
          <DeviceSelect value={prefs.micDeviceId} devices={mics} onChange={(id) => update({ micDeviceId: id })} label={t("settings.mic")} fallback={t("settings.systemDefault")} />
          {!labelled && (
            <button type="button" onClick={allowMic} className="mt-2 text-[13px] font-medium text-brand-700 hover:underline">
              {t("settings.allowMic")}
            </button>
          )}
        </Row>
        <Row label={t("settings.speaker")}>
          {outputSelectable ? (
            <DeviceSelect value={prefs.speakerDeviceId} devices={speakers} onChange={(id) => update({ speakerDeviceId: id })} label={t("settings.speaker")} fallback={t("settings.systemDefault")} />
          ) : (
            <p className="text-[13px] text-ink-muted">{t("settings.speakerUnsupported")}</p>
          )}
        </Row>
        {m.deviceNotice && <p className="px-5 py-3 text-[13px] text-warning-700">{m.deviceNotice}</p>}
      </Section>
    </>
  );
}

function DeviceSelect({ value, devices, onChange, label, fallback }: { value: string | null; devices: AudioDevice[]; onChange(id: string | null): void; label: string; fallback: string }) {
  const known = !value || devices.some((d) => d.id === value);
  return (
    <select
      aria-label={label}
      value={value ?? ""}
      onChange={(e) => onChange(e.target.value || null)}
      className="h-10 w-full rounded-xl border border-line bg-canvas px-3 text-[15px] text-ink focus:border-brand-500 focus:outline-none focus:ring-2 focus:ring-brand-500/20"
    >
      <option value="">{fallback}</option>
      {devices.map((d, i) => (
        <option key={d.id} value={d.id}>
          {d.label || `${label} ${i + 1}`}
        </option>
      ))}
      {!known && value && <option value={value}>{label} (—)</option>}
    </select>
  );
}
