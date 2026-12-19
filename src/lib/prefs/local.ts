// Device-level preference storage (layer 1). Only non-sensitive settings live
// here: interface language, assistant name, onboarding flag, voice profile, and
// a random device id. No credentials, no business data. When signed in,
// Supabase (layer 2) is authoritative and this is a cache / offline fallback.
// Everything degrades gracefully when storage or cookies are unavailable.

import { isUiLang, type UiLang } from "../i18n/strings.ts";
import { DEFAULT_PROFILE, parseProfile, type VadProfile } from "../voice/adaptive.ts";
import { DEFAULT_SLEEP_AFTER, SLEEP_OPTIONS, type SleepAfter } from "../voice/live.ts";

export const UI_LANG_COOKIE = "mta_ui_lang";
const KEY = "mta.prefs.v1";
const DEVICE_KEY = "mta.device";

export type ReplyLanguage = "auto" | "en" | "pcm" | "yo";
export type Prefs = {
  uiLanguage: UiLang;
  assistantName: string;
  replyLanguage: ReplyLanguage;
  voiceReplies: "auto" | "on" | "off";
  vadProfile: VadProfile;
  onboardingCompleted: boolean;
  /** Live Mode: minutes idle before sleeping (synced with the account). */
  sleepAfter: SleepAfter;
  /** How readily the wake phrase is accepted (synced). */
  wakeSensitivity: "strict" | "balanced" | "relaxed";
  /** Microphone / speaker for this browser only (device ids mean nothing elsewhere; never synced). */
  micDeviceId: string | null;
  speakerDeviceId: string | null;
  /** Live Mode: keep listening while Muyiwa speaks, so the trader can talk over it (best with headphones). This browser only. */
  bargeIn: boolean;
  /** True once the trader has set "Talk over" themselves; until then it is ON (an old saved "off" was only the former default). */
  bargeInChosen: boolean;
  /** How the trader works with Muyiwa on THIS device: voice (mic and live agent) or text (keyboard first). Never grants access to anything. */
  interactionMode: "voice" | "text";
  /** Soft sound cues (listening ready, saved, problem). 0..1. Off completely with cuesEnabled=false. This browser only. */
  cuesEnabled: boolean;
  cueVolume: number;
  /** A short vibration with the cues where the device supports it. */
  haptics: boolean;
  /** Buyer–Seller Interpreter: which way the next phrase is translated (auto = detect). */
  interpreterDirection: "auto" | "en_yo" | "yo_en";
};

export const DEFAULT_PREFS: Prefs = {
  uiLanguage: "en",
  assistantName: "Muyiwa",
  replyLanguage: "auto",
  voiceReplies: "auto",
  vadProfile: DEFAULT_PROFILE,
  onboardingCompleted: false,
  sleepAfter: DEFAULT_SLEEP_AFTER,
  wakeSensitivity: "balanced",
  micDeviceId: null,
  speakerDeviceId: null,
  bargeIn: true,
  bargeInChosen: false,
  interactionMode: "voice",
  cuesEnabled: true,
  cueVolume: 0.5,
  haptics: true,
  interpreterDirection: "auto",
};

const NAME_RE = /^\p{L}[\p{L} .'-]{0,23}$/u;
export function validAssistantName(name: string): string | null {
  const n = name.trim().replace(/\s+/g, " ");
  return n.length >= 1 && n.length <= 24 && NAME_RE.test(n) ? n : null;
}

/** Untrusted JSON (storage or database row) → valid prefs, field by field. */
export function parsePrefs(raw: unknown, base: Prefs = DEFAULT_PREFS): Prefs {
  if (typeof raw !== "object" || raw === null) return { ...base };
  const o = raw as Record<string, unknown>;
  const pick = <T,>(v: unknown, ok: (x: unknown) => x is T, d: T): T => (ok(v) ? v : d);
  const isReply = (x: unknown): x is ReplyLanguage => x === "auto" || x === "en" || x === "pcm" || x === "yo";
  const isVoice = (x: unknown): x is Prefs["voiceReplies"] => x === "auto" || x === "on" || x === "off";
  const name = typeof o.assistantName === "string" ? validAssistantName(o.assistantName) : null;
  const isSleep = (x: unknown): x is SleepAfter => SLEEP_OPTIONS.includes(x as SleepAfter);
  const isSens = (x: unknown): x is Prefs["wakeSensitivity"] => x === "strict" || x === "balanced" || x === "relaxed";
  // Device ids are opaque browser tokens: accept only a bounded, plain string.
  const devId = (x: unknown, d: string | null) => (x === null ? null : typeof x === "string" && /^[\w+/=-]{1,128}$/.test(x) ? x : d);
  const sleepRaw = typeof o.sleepAfter === "string" && /^\d+$/.test(o.sleepAfter) ? Number(o.sleepAfter) : o.sleepAfter;
  return {
    uiLanguage: pick(o.uiLanguage, isUiLang, base.uiLanguage),
    assistantName: name ?? base.assistantName,
    replyLanguage: pick(o.replyLanguage, isReply, base.replyLanguage),
    voiceReplies: pick(o.voiceReplies, isVoice, base.voiceReplies),
    vadProfile: o.vadProfile !== undefined ? parseProfile(o.vadProfile) : base.vadProfile,
    onboardingCompleted: typeof o.onboardingCompleted === "boolean" ? o.onboardingCompleted : base.onboardingCompleted,
    sleepAfter: pick(sleepRaw, isSleep, base.sleepAfter),
    wakeSensitivity: pick(o.wakeSensitivity, isSens, base.wakeSensitivity),
    micDeviceId: devId(o.micDeviceId, base.micDeviceId),
    speakerDeviceId: devId(o.speakerDeviceId, base.speakerDeviceId),
    bargeInChosen: o.bargeInChosen === true,
    bargeIn: o.bargeInChosen === true && typeof o.bargeIn === "boolean" ? o.bargeIn : base.bargeIn,
    interactionMode: o.interactionMode === "text" || o.interactionMode === "voice" ? o.interactionMode : base.interactionMode,
    cuesEnabled: typeof o.cuesEnabled === "boolean" ? o.cuesEnabled : base.cuesEnabled,
    cueVolume: typeof o.cueVolume === "number" && o.cueVolume >= 0 && o.cueVolume <= 1 ? o.cueVolume : base.cueVolume,
    haptics: typeof o.haptics === "boolean" ? o.haptics : base.haptics,
    interpreterDirection: o.interpreterDirection === "en_yo" || o.interpreterDirection === "yo_en" || o.interpreterDirection === "auto" ? o.interpreterDirection : base.interpreterDirection,
  };
}

export type KV = { get(k: string): string | null; set(k: string, v: string): void; remove(k: string): void };

export function loadLocal(kv: KV | null): { prefs: Prefs; known: boolean } {
  try {
    const raw = kv?.get(KEY);
    return raw ? { prefs: parsePrefs(JSON.parse(raw)), known: true } : { prefs: { ...DEFAULT_PREFS }, known: false };
  } catch {
    return { prefs: { ...DEFAULT_PREFS }, known: false };
  }
}

export function saveLocal(kv: KV | null, prefs: Prefs): void {
  try {
    kv?.set(KEY, JSON.stringify(prefs));
  } catch {
    /* storage full or blocked: preferences still work for this session */
  }
}

/** A random first-party id for this browser (never derived from the device; no fingerprinting). */
export function deviceId(kv: KV | null, random: () => string): string | null {
  try {
    const have = kv?.get(DEVICE_KEY);
    if (have && /^[0-9a-f-]{36}$/i.test(have)) return have;
    const id = random();
    kv?.set(DEVICE_KEY, id);
    return kv ? id : null;
  } catch {
    return null;
  }
}

/** Database row (snake_case, migrations 10–11) ⇄ Prefs. Device choices are never in the row. */
export function fromRow(row: Record<string, unknown> | null, base: Prefs): Prefs {
  if (!row) return base;
  return parsePrefs(
    {
      uiLanguage: row.ui_language,
      assistantName: row.assistant_name,
      replyLanguage: row.reply_language,
      voiceReplies: row.voice_replies,
      vadProfile: row.vad_profile,
      onboardingCompleted: row.onboarding_completed,
      sleepAfter: row.sleep_after,
      wakeSensitivity: row.wake_sensitivity,
      micDeviceId: base.micDeviceId,
      speakerDeviceId: base.speakerDeviceId,
      bargeIn: base.bargeIn,
      bargeInChosen: base.bargeInChosen,
      interactionMode: base.interactionMode,
      cuesEnabled: base.cuesEnabled,
      cueVolume: base.cueVolume,
      haptics: base.haptics,
      interpreterDirection: base.interpreterDirection,
    },
    base,
  );
}
export function toRow(p: Prefs): Record<string, unknown> {
  return {
    ui_language: p.uiLanguage,
    assistant_name: p.assistantName,
    reply_language: p.replyLanguage,
    voice_replies: p.voiceReplies,
    vad_profile: p.vadProfile,
    onboarding_completed: p.onboardingCompleted,
    sleep_after: String(p.sleepAfter),
    wake_sensitivity: p.wakeSensitivity,
  };
}
