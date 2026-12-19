// Validation of one completed voice turn sent as multipart/form-data.
// Runs in Deno (Edge Function) and Node (tests): uses only web-standard APIs.

import { RequestError } from "./errors.ts";

export const MAX_AUDIO_BYTES = 1_500_000; // ~60 s of speech at up to ~190 kbit/s
export const MAX_FORM_BYTES = MAX_AUDIO_BYTES + 16 * 1024;
export const MAX_DURATION_MS = 61_000; // 60 s limit + finalisation slack
export const MIN_DURATION_MS = 300;
export const MIN_AUDIO_BYTES = 512;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Container formats a browser MediaRecorder can produce, mapped to the MIME type
 * sent to Gemini. Gemini's audio docs list webm, ogg, aac and m4a; Safari's
 * "audio/mp4" recordings are MP4/AAC, sent as audio/m4a (not yet verified live).
 */
const MIME_MAP: Record<string, string> = {
  "audio/webm": "audio/webm",
  "audio/ogg": "audio/ogg",
  "audio/mp4": "audio/m4a",
  "audio/x-m4a": "audio/m4a",
  "audio/m4a": "audio/m4a",
  "audio/aac": "audio/aac",
  "audio/wav": "audio/wav", // a wake-phrase utterance captured on the device (16-bit PCM)
  "audio/x-wav": "audio/wav",
};

/** Checks the file really is the container it claims to be. */
function sniff(bytes: Uint8Array): string | null {
  if (bytes.length < 12) return null;
  if (bytes[0] === 0x1a && bytes[1] === 0x45 && bytes[2] === 0xdf && bytes[3] === 0xa3) return "webm";
  if (bytes[0] === 0x4f && bytes[1] === 0x67 && bytes[2] === 0x67 && bytes[3] === 0x53) return "ogg";
  if (bytes[4] === 0x66 && bytes[5] === 0x74 && bytes[6] === 0x79 && bytes[7] === 0x70) return "mp4";
  if (bytes[0] === 0xff && (bytes[1] & 0xf6) === 0xf0) return "aac"; // ADTS
  if (bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46 && bytes[8] === 0x57 && bytes[9] === 0x41 && bytes[10] === 0x56 && bytes[11] === 0x45) return "wav"; // RIFF…WAVE
  return null;
}
const CONTAINER: Record<string, string> = {
  "audio/webm": "webm",
  "audio/ogg": "ogg",
  "audio/m4a": "mp4",
  "audio/aac": "aac",
  "audio/wav": "wav",
};

export type VoiceRequest = {
  action: "voice";
  /** Set when the recording is an Interpreter turn ("interpret"): same validation, different handler. */
  interpret?: { direction: "en_yo" | "yo_en" | "auto"; corrects_message_id: string | null };
  conversation_id: string | null;
  client_turn_id: string;
  duration_ms: number;
  mime_type: string; // normalised, as sent to Gemini
  audio: Uint8Array;
};

/** Reads a request body without ever holding more than `max` bytes. */
export async function readBodyCapped(req: Request, max: number): Promise<Uint8Array> {
  const declared = Number(req.headers.get("content-length") ?? "0");
  if (declared > max) throw new RequestError(413, "Recording is too large.");
  if (!req.body) return new Uint8Array();
  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > max) {
      await reader.cancel();
      throw new RequestError(413, "Recording is too large.");
    }
    chunks.push(value);
  }
  const out = new Uint8Array(total);
  let off = 0;
  for (const c of chunks) {
    out.set(c, off);
    off += c.byteLength;
  }
  return out;
}

/** Parses and validates a multipart voice turn. Throws RequestError(4xx) on anything wrong. */
export async function parseVoiceRequest(req: Request): Promise<VoiceRequest> {
  const contentType = req.headers.get("content-type") ?? "";
  if (!/^multipart\/form-data;\s*boundary=/i.test(contentType)) throw new RequestError(415, "Expected multipart/form-data.");
  const body = await readBodyCapped(req, MAX_FORM_BYTES);
  let form: FormData;
  try {
    form = await new Response(body as unknown as BodyInit, { headers: { "content-type": contentType } }).formData();
  } catch {
    throw new RequestError(400, "Invalid form data.");
  }

  const action = form.get("action");
  if (action !== "voice" && action !== "interpret") throw new RequestError(400, "Unknown action.");
  const conv = form.get("conversation_id");
  const conversationId = typeof conv === "string" && conv !== "" ? conv : null;
  if (conversationId !== null && !UUID.test(conversationId)) throw new RequestError(400, "Invalid conversation_id.");
  const turn = form.get("client_turn_id");
  if (typeof turn !== "string" || !UUID.test(turn)) throw new RequestError(400, "Invalid client_turn_id.");
  const durRaw = form.get("duration_ms");
  const duration = typeof durRaw === "string" ? Number(durRaw) : NaN;
  if (!Number.isInteger(duration) || duration < MIN_DURATION_MS) throw new RequestError(400, "Recording is too short.");
  if (duration > MAX_DURATION_MS) throw new RequestError(413, "Recording is longer than 60 seconds.");

  const file = form.get("audio");
  if (!file || typeof file === "string") throw new RequestError(400, "audio is required.");
  const baseType = (file.type || "").split(";")[0].trim().toLowerCase();
  const mime = MIME_MAP[baseType];
  if (!mime) throw new RequestError(415, "Unsupported audio format.");
  if (file.size > MAX_AUDIO_BYTES) throw new RequestError(413, "Recording is too large.");
  if (file.size < MIN_AUDIO_BYTES) throw new RequestError(400, "Recording is empty.");
  const audio = new Uint8Array(await file.arrayBuffer());
  if (sniff(audio) !== CONTAINER[mime]) throw new RequestError(415, "The recording does not match its declared format.");

  let interpret: VoiceRequest["interpret"];
  if (action === "interpret") {
    const dir = form.get("direction");
    interpret = { direction: dir === "en_yo" || dir === "yo_en" ? dir : "auto", corrects_message_id: null };
  }
  return { action: "voice", ...(interpret ? { interpret } : {}), conversation_id: conversationId, client_turn_id: turn.toLowerCase(), duration_ms: duration, mime_type: mime, audio };
}

/** Base64 without Buffer (works in Deno and Node). */
export function toBase64(bytes: Uint8Array): string {
  let s = "";
  const CHUNK = 0x8000;
  for (let i = 0; i < bytes.length; i += CHUNK) {
    s += String.fromCharCode(...bytes.subarray(i, i + CHUNK));
  }
  return btoa(s);
}
