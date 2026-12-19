// Speech-routing configuration from Edge Function secrets. Defaults are safe:
// routing is OFF unless SPEECH_ROUTING=on, so the deployed single-call voice
// path keeps working exactly as before until routing has been tested.
import { parsePolicies } from "./language-registry.ts";
import { NAIJA_DEFAULT_FORMATS, NAIJA_MAX_SECONDS } from "./naijallm-stt.ts";
import type { RoutingConfig } from "./types.ts";

export function routingConfigFromEnv(get: (name: string) => string | undefined): RoutingConfig {
  const seconds = Number(get("NAIJA_ASR_MAX_SECONDS") ?? "");
  const formats = (get("NAIJA_ASR_FORMATS") ?? "")
    .split(",")
    .map((s) => s.trim().toLowerCase())
    .filter((s) => /^audio\/[a-z0-9.+-]+$/.test(s));
  return {
    enabled: (get("SPEECH_ROUTING") ?? "").trim().toLowerCase() === "on",
    policies: parsePolicies(get("SPEECH_ROUTE_POLICY")),
    codeSwitch: (get("SPEECH_CODESWITCH") ?? "").trim().toLowerCase() === "primary" ? "primary" : "gemini",
    // Documented: ≤ 5 minutes, WebM/OGG/M4A among the accepted formats. Overridable, never widened by default.
    specialistMaxMs: (Number.isFinite(seconds) && seconds > 0 ? Math.min(seconds, NAIJA_MAX_SECONDS) : NAIJA_MAX_SECONDS) * 1000,
    specialistMimeTypes: formats.length ? formats : [...NAIJA_DEFAULT_FORMATS],
  };
}
