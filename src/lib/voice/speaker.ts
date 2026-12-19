// Muyiwa's voice output controller. One instance per app (owned by the
// MuyiwaProvider). It decides WHETHER and WHEN a stored reply is spoken and
// guarantees:
//  - one audio element, so playback never overlaps;
//  - each reply is spoken automatically at most once;
//  - a reply from an old conversation, or one that arrives after the trader
//    stopped playback / started a new recording, is never played (generation);
//  - more important replies (a saved result, then a confirmation question)
//    interrupt less important ones; less important ones wait (one slot);
//  - stopping playback only stops audio — it never touches a database task;
//  - autoplay refusals become a visible "tap to hear" state, never an error loop.
// Spoken text and audio come from the server by message id (no text is sent).
// Plain TypeScript (no TS parameter properties) so it runs under node's
// --experimental-strip-types in tests.

export type SpeakMode = "auto" | "on" | "off";
export type SpeakPace = "normal" | "slow";
export type SpeakerStatus = "idle" | "loading" | "playing" | "blocked" | "unavailable";
export type SpeakerSnapshot = {
  status: SpeakerStatus;
  messageId: string | null;
  /** Shown when a reply could not be spoken (e.g. language not supported yet). */
  notice: { messageId: string; text: string } | null;
  mode: SpeakMode;
  pace: SpeakPace;
};

/** Minimal shape of a stored reply the controller needs. */
export type SpeakableReply = {
  id: string;
  role: string;
  structured_data?: { type?: string; speech?: string | null; voice?: { command: string; target?: string | null } | null } | null;
};

export type AudioLike = {
  src: string;
  play(): Promise<void>;
  pause(): void;
  onended: (() => void) | null;
  onerror: (() => void) | null;
  /** Playback position in seconds (HTMLAudioElement has it). Used only to drive the waveform. */
  currentTime?: number;
  /** Output device (Chrome/Edge/Firefox desktop; absent on Safari/iOS). */
  setSinkId?(id: string): Promise<void>;
};

export type FetchSpeech = (
  messageId: string,
  pace: SpeakPace,
) => Promise<{ ok: true; blob: Blob } | { ok: false; code: string; message: string }>;

export type SpeakerDeps = {
  fetchSpeech: FetchSpeech;
  createAudio(): AudioLike;
  createUrl(blob: Blob): string;
  revokeUrl(url: string): void;
  storage: { get(key: string): string | null; set(key: string, value: string): void } | null;
  /**
   * Optional: loudness envelope (0..1 per 40 ms) of the audio, decoded separately.
   * Playback never goes through Web Audio (unreliable on iOS); this only feeds the waveform.
   */
  analyse?(blob: Blob): Promise<Float32Array | null>;
  /**
   * Optional fallback: speak the reply with the device's own voice when the server voice is unavailable.
   * Returns false when it cannot (no device voice, or no text); calls onEnd when finished.
   */
  speakDevice?(messageId: string, pace: SpeakPace, onEnd: () => void): boolean;
};

const MODE_KEY = "mta.muyiwa.voiceReplies";
const PACE_KEY = "mta.muyiwa.voicePace";
const CACHE_LIMIT = 12;
/** A tiny silent WAV used to unlock audio playback inside a user gesture (iOS Safari). */
const SILENT_WAV = "data:audio/wav;base64,UklGRiQAAABXQVZFZm10IBAAAAABAAEAQB8AAEAfAAABAAgAZGF0YQAAAAA=";

/** 1 = saved/failed result, 2 = confirmation question, 3 = everything else. Lower is more important. */
export function replyPriority(r: SpeakableReply): 1 | 2 | 3 {
  const t = r.structured_data?.type;
  if (t === "result") return 1;
  if (t === "proposal") return 2;
  return 3;
}

export function isSpeakable(r: SpeakableReply): boolean {
  return r.role === "assistant" && r.structured_data?.speech !== null && !r.structured_data?.voice;
}

type Item = { messageId: string; pace: SpeakPace; priority: number; gen: number };

export class VoiceOutput {
  private envelopes = new Map<string, Float32Array>();
  private playingKey: string | null = null;
  private readonly deps: SpeakerDeps;
  private readonly onChange: (s: SpeakerSnapshot) => void;
  private audio: AudioLike | null = null;
  private snap: SpeakerSnapshot;
  private gen = 0;
  private current: Item | null = null;
  private queued: Item | null = null;
  private readonly spoken = new Set<string>();
  private readonly cache = new Map<string, string>(); // `${id}:${pace}` → object URL
  private conversationId: string | null = null;
  /** Conversations in which the trader has spoken (auto mode speaks there). */
  private readonly voiceConversations = new Set<string>();
  /** Metrics: synthesis requests made (cache hits excluded). */
  requests = 0;

  constructor(deps: SpeakerDeps, onChange: (s: SpeakerSnapshot) => void) {
    this.deps = deps;
    this.onChange = onChange;
    const mode = deps.storage?.get(MODE_KEY);
    const pace = deps.storage?.get(PACE_KEY);
    this.snap = {
      status: "idle",
      messageId: null,
      notice: null,
      mode: mode === "on" || mode === "off" ? mode : "auto",
      pace: pace === "slow" ? "slow" : "normal",
    };
  }

  get snapshot(): SpeakerSnapshot {
    return this.snap;
  }

  private set(patch: Partial<SpeakerSnapshot>) {
    this.snap = { ...this.snap, ...patch };
    this.onChange(this.snap);
  }

  setMode(mode: SpeakMode) {
    this.deps.storage?.set(MODE_KEY, mode);
    if (mode === "off") this.stop();
    this.set({ mode });
  }

  setPace(pace: SpeakPace) {
    this.deps.storage?.set(PACE_KEY, pace);
    this.set({ pace });
  }

  /**
   * Speaker / headphones for spoken replies; null = system default. Applied where
   * the browser supports choosing an output (setSinkId); elsewhere the system
   * default is used and this is a no-op.
   */
  setOutputDevice(deviceId: string | null) {
    this.outputDevice = deviceId;
    if (this.audio) this.applySink(this.audio);
  }
  private outputDevice: string | null = null;
  private applySink(a: AudioLike) {
    if (!a.setSinkId) return;
    void a.setSinkId(this.outputDevice ?? "").catch(() => {
      // The device disappeared: fall back to the default output.
      if (this.outputDevice) void a.setSinkId?.("").catch(() => {});
    });
  }

  /** Call inside a user gesture (mic tap, send) so later playback is allowed on strict browsers. */
  unlock() {
    if (this.audio) return;
    try {
      this.audio = this.deps.createAudio();
      this.applySink(this.audio);
      this.audio.src = SILENT_WAV;
      void this.audio.play().catch(() => {});
    } catch {
      this.audio = null;
    }
  }

  setConversation(id: string | null) {
    if (id !== this.conversationId) {
      this.conversationId = id;
      this.stop();
    }
  }

  markVoiceConversation(id: string) {
    this.voiceConversations.add(id);
  }

  /** Stops audio now and discards anything pending or still loading. Never affects records. */
  stop() {
    this.gen++;
    this.queued = null;
    this.current = null;
    if (this.audio) {
      this.audio.onended = null;
      this.audio.onerror = null;
      try {
        this.audio.pause();
      } catch {
        /* ignore */
      }
    }
    if (this.snap.status !== "idle" || this.snap.messageId) this.set({ status: "idle", messageId: null });
  }

  /** Whether replies in this conversation should be spoken automatically. */
  shouldSpeak(conversationId: string | null, viaVoice: boolean): boolean {
    if (this.snap.mode === "off") return false;
    // Muyiwa speaks back by default ("auto" and "on"); only "off" keeps him quiet.
    if (this.snap.mode === "on" || this.snap.mode === "auto") return true;
    return viaVoice || (conversationId !== null && this.voiceConversations.has(conversationId));
  }

  /**
   * New replies from the server for `conversationId`. Speaks the most important
   * speakable one (once), and applies voice commands.
   */
  offer(replies: SpeakableReply[], conversationId: string, viaVoice: boolean) {
    if (conversationId !== this.conversationId) return; // stale conversation
    for (const r of replies) {
      const cmd = r.structured_data?.voice;
      if (!cmd) continue;
      if (cmd.command === "stop") this.stop();
      else if (cmd.command === "mute") this.setMode("off");
      else if (cmd.command === "unmute") this.setMode("on");
      else if (cmd.command === "slower") {
        this.setPace("slow");
        if (cmd.target) void this.replay(cmd.target);
      } else if (cmd.command === "repeat" && cmd.target) void this.replay(cmd.target);
      return; // a command turn never speaks anything else
    }
    if (!this.shouldSpeak(conversationId, viaVoice)) return;
    const candidates = replies.filter((r) => isSpeakable(r) && !this.spoken.has(r.id));
    if (!candidates.length) return;
    const best = candidates.reduce((a, b) => (replyPriority(b) < replyPriority(a) ? b : a));
    this.spoken.add(best.id);
    this.enqueue({ messageId: best.id, pace: this.snap.pace, priority: replyPriority(best), gen: this.gen });
  }

  /** Explicit replay (button, "repeat that"). Always allowed, even when automatic replies are off. */
  async replay(messageId: string) {
    this.stop();
    this.spoken.add(messageId);
    await this.run({ messageId, pace: this.snap.pace, priority: 0, gen: this.gen });
  }

  private enqueue(item: Item) {
    if (!this.current) {
      void this.run(item);
    } else if (item.priority < this.current.priority) {
      const gen = ++this.gen; // interrupt the less important reply
      this.queued = null;
      try {
        this.audio?.pause();
      } catch {
        /* ignore */
      }
      void this.run({ ...item, gen });
    } else if (!this.queued || item.priority <= this.queued.priority) {
      this.queued = item; // one waiting slot; a less important reply never displaces a more important one
    }
  }

  private async run(item: Item) {
    this.current = item;
    this.set({ status: "loading", messageId: item.messageId, notice: null });
    const key = `${item.messageId}:${item.pace}`;
    let url = this.cache.get(key) ?? null;
    this.playingKey = key;
    if (!url) {
      this.requests++;
      let res: Awaited<ReturnType<FetchSpeech>>;
      try {
        res = await this.deps.fetchSpeech(item.messageId, item.pace);
      } catch {
        res = { ok: false, code: "network", message: "Muyiwa's voice couldn't load. The reply is on screen." };
      }
      if (item.gen !== this.gen) return; // stopped / superseded while loading
      if (!res.ok && res.code !== "nothing_to_say" && this.deps.speakDevice) {
        const gen = item.gen;
        const started = this.deps.speakDevice(item.messageId, item.pace, () => {
          if (gen !== this.gen) return;
          this.current = null;
          this.set({ status: "idle", messageId: null });
          this.next();
        });
        if (started) {
          this.set({ status: "playing", messageId: item.messageId, notice: null });
          return;
        }
      }
      if (!res.ok) {
        this.current = null;
        const quiet = res.code === "nothing_to_say";
        this.set({ status: quiet ? "idle" : "unavailable", messageId: quiet ? null : item.messageId, notice: quiet ? null : { messageId: item.messageId, text: res.message } });
        this.next();
        return;
      }
      url = this.deps.createUrl(res.blob);
      this.remember(key, url);
      // Decode for the waveform in parallel; playback does not wait for it.
      if (this.deps.analyse) {
        void this.deps.analyse(res.blob).then((env) => {
          if (env) this.envelopes.set(key, env);
        }).catch(() => {});
      }
    }
    if (item.gen !== this.gen) return;
    const audio = this.audio ?? (this.audio = this.deps.createAudio());
    if (this.outputDevice) this.applySink(audio);
    audio.onended = () => {
      if (item.gen !== this.gen) return;
      this.current = null;
      this.set({ status: "idle", messageId: null });
      this.next();
    };
    audio.onerror = () => {
      if (item.gen !== this.gen) return;
      this.current = null;
      this.set({ status: "unavailable", messageId: item.messageId, notice: { messageId: item.messageId, text: "This reply couldn't be played. It is on screen." } });
      this.next();
    };
    audio.src = url;
    try {
      await audio.play();
      if (item.gen === this.gen) this.set({ status: "playing", messageId: item.messageId });
    } catch (e) {
      if (item.gen !== this.gen) return;
      this.current = null;
      // NotAllowedError: the browser wants a tap first. Offer it; don't retry on our own.
      const blocked = (e as { name?: string })?.name === "NotAllowedError";
      this.set({
        status: blocked ? "blocked" : "unavailable",
        messageId: item.messageId,
        notice: blocked ? null : { messageId: item.messageId, text: "This reply couldn't be played. It is on screen." },
      });
    }
  }

  private next() {
    const q = this.queued;
    this.queued = null;
    if (q && q.gen === this.gen) void this.run(q);
  }

  /** The envelope and playback position of what is playing now, for the waveform; null when silent. */
  playback(): { envelope: Float32Array; time: number } | null {
    if (this.snap.status !== "playing" || !this.playingKey || !this.audio) return null;
    const envelope = this.envelopes.get(this.playingKey);
    const time = this.audio.currentTime;
    return envelope && typeof time === "number" ? { envelope, time } : null;
  }

  private remember(key: string, url: string) {
    this.cache.set(key, url);
    while (this.cache.size > CACHE_LIMIT) {
      const [oldKey, oldUrl] = this.cache.entries().next().value as [string, string];
      this.cache.delete(oldKey);
      this.envelopes.delete(oldKey);
      this.deps.revokeUrl(oldUrl);
    }
  }

  dispose() {
    this.stop();
    for (const url of this.cache.values()) this.deps.revokeUrl(url);
    this.cache.clear();
  }
}
