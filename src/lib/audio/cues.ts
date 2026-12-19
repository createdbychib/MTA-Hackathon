// Soft sound cues (Prototype 1.5). Replaces the old two-step beep, whose notes started and switched
// abruptly (audible clicks) at a fixed volume. Every cue here is built from sine waves shaped by a
// raised-cosine (Hann) envelope, so it fades in and out with no click, at a low level, short and
// pitched in a warm range. The three families are easy to tell apart without looking:
//   • "ready"  — two gentle rising notes: Muyiwa is listening (or woke)
//   • "saved"  — one soft rounded note: the DATABASE confirmed a save (never played for a draft)
//   • "problem" — two low falling notes: something failed or needs attention (clearly not the others)
// Cues are muted completely with `enabled=false`, scale with `volume`, never play while Muyiwa is
// speaking (see `gate`), and can add a short vibration where the device supports it.

export type CueKind = "ready" | "saved" | "problem" | "done" | "action";
export type CueSettings = { enabled: boolean; volume: number; haptics: boolean; sinkId: string | null };

type Note = { f: number; start: number; dur: number; gain: number };
const SPEC: Record<CueKind, { notes: Note[]; total: number }> = {
  ready: { notes: [{ f: 523.25, start: 0, dur: 0.11, gain: 1 }, { f: 659.25, start: 0.085, dur: 0.14, gain: 0.9 }], total: 0.26 },
  saved: { notes: [{ f: 783.99, start: 0, dur: 0.24, gain: 1 }, { f: 1567.98, start: 0, dur: 0.24, gain: 0.12 }], total: 0.26 },
  // "done": a bright two-step chime with a soft octave shimmer when Muyiwa finishes speaking (Siri-like, original tones).
  done: { notes: [{ f: 880, start: 0, dur: 0.16, gain: 0.8 }, { f: 1318.51, start: 0.09, dur: 0.24, gain: 0.85 }, { f: 2637.02, start: 0.09, dur: 0.24, gain: 0.08 }], total: 0.34 },
  // "action": a tiny soft tick when Muyiwa starts doing something (looking up, preparing, saving).
  action: { notes: [{ f: 1046.5, start: 0, dur: 0.05, gain: 0.55 }], total: 0.06 },
  problem: { notes: [{ f: 349.23, start: 0, dur: 0.13, gain: 1 }, { f: 261.63, start: 0.11, dur: 0.18, gain: 0.95 }], total: 0.31 },
};
/** Peak amplitude at volume 1. Kept well below full scale: a cue is a hint, not an alert. */
const PEAK = 0.32;
const SR = 24_000;

/** The 16-bit mono samples of a cue (pure; tested). Starts and ends at exactly 0. */
export function renderCue(kind: CueKind): Int16Array {
  const { notes, total } = SPEC[kind];
  const n = Math.round(SR * total);
  const out = new Float32Array(n);
  for (const note of notes) {
    const from = Math.round(note.start * SR);
    const len = Math.round(note.dur * SR);
    for (let i = 0; i < len && from + i < n; i++) {
      const hann = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (len - 1)); // 0 → 1 → 0
      out[from + i] += Math.sin((2 * Math.PI * note.f * i) / SR) * hann * note.gain;
    }
  }
  const pcm = new Int16Array(n);
  for (let i = 0; i < n; i++) pcm[i] = Math.round(Math.max(-1, Math.min(1, out[i] * PEAK)) * 32767);
  return pcm;
}

function wavUrl(pcm: Int16Array): string {
  const b = new ArrayBuffer(44 + pcm.length * 2);
  const v = new DataView(b);
  const w = (o: number, s: string) => [...s].forEach((c, i) => v.setUint8(o + i, c.charCodeAt(0)));
  w(0, "RIFF"); v.setUint32(4, 36 + pcm.length * 2, true); w(8, "WAVEfmt ");
  v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
  v.setUint32(24, SR, true); v.setUint32(28, SR * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true);
  w(36, "data"); v.setUint32(40, pcm.length * 2, true);
  pcm.forEach((s, i) => v.setInt16(44 + i * 2, s, true));
  return URL.createObjectURL(new Blob([b], { type: "audio/wav" }));
}

const urls: Partial<Record<CueKind, string>> = {};
let settings: CueSettings = { enabled: true, volume: 0.5, haptics: true, sinkId: null };
/** Returns true while a cue would collide with speech (Muyiwa talking, or a voice reply loading). */
let gate: () => boolean = () => false;

export function configureCues(s: Partial<CueSettings>): void {
  settings = { ...settings, ...s, volume: Math.max(0, Math.min(1, s.volume ?? settings.volume)) };
}
export function setCueGate(blocked: () => boolean): void {
  gate = blocked;
}
export function cueSettings(): CueSettings {
  return settings;
}

export function playCue(kind: CueKind, opts: { force?: boolean } = {}): void {
  if ((!settings.enabled || settings.volume === 0) && !opts.force) return;
  if (!opts.force && gate()) return; // never over Muyiwa's voice
  try {
    if (settings.haptics && typeof navigator !== "undefined" && "vibrate" in navigator) navigator.vibrate(kind === "problem" ? [12, 40, 12] : 8);
    const url = (urls[kind] ??= wavUrl(renderCue(kind)));
    const a = new Audio(url) as HTMLAudioElement & { setSinkId?: (id: string) => Promise<void> };
    a.volume = settings.volume;
    if (settings.sinkId && a.setSinkId) void a.setSinkId(settings.sinkId).catch(() => {});
    void a.play().catch(() => {});
  } catch {
    /* no audio output: the visual state still shows */
  }
}
