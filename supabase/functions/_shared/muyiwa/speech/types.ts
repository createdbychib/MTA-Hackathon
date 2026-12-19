// Types for adaptive speech routing. No runtime imports.
import type { NaijaCode, RouteId, RoutePolicy, SpeechVariety } from "./language-registry.ts";

/** The finalized recording, held in memory for the whole turn (never stored). */
export type RecordedAudio = { bytes: Uint8Array; mimeType: string; durationMs: number };

export type SttFailure = "not_configured" | "timeout" | "rate_limited" | "unavailable" | "unsupported_audio" | "malformed";
export type SttResult = { ok: true; text: string; ms: number } | { ok: false; error: SttFailure; detail?: string };

/** A specialist speech-to-text provider. Called at most once per turn and never retried. */
export interface SttProvider {
  readonly name: string;
  transcribe(audio: RecordedAudio, code: NaijaCode): Promise<SttResult>;
}

export type RoutingConfig = {
  /** SPEECH_ROUTING=on. Off = the original single-call voice path, unchanged. */
  enabled: boolean;
  policies: Record<SpeechVariety, RoutePolicy>;
  /** How a code-switched turn is treated: "gemini" (default, treat as mixed) or route by its primary language. */
  codeSwitch: "gemini" | "primary";
  /** Longest recording the specialist accepts, and the formats it accepts (normalised MIME types). */
  specialistMaxMs: number;
  specialistMimeTypes: string[];
};

export type SpeechProviderId = "gemini" | "naijallm";

export type RouteDecision = {
  route: RouteId;
  variety: SpeechVariety;
  provider: SpeechProviderId;
  code: NaijaCode | null;
  /** Short codes explaining the decision (metrics, tests). Never transcript text. */
  reasons: string[];
};
