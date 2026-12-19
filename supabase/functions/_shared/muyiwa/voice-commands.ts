// Commands about Muyiwa's VOICE, not about the shop. Strict whole-utterance
// matches (like the confirmation lexicon), checked before anything else, so
// "stop" means "stop talking" and never cancels or confirms a record.
// Pidgin/Yoruba phrasings need native-speaker review (docs/MUYIWA.md).
import { normalizeUtterance } from "./confirmation.ts";
import type { VoiceCommand } from "./types.ts";

const P = "( (please|abeg|jowo|e jowo|o|now|muyiwa|sir|ma))*";
const LEAD = "^((muyiwa|abeg|please|e jowo) )?";

const RULES: [VoiceCommand, RegExp][] = [
  ["mute", new RegExp(`${LEAD}(don t (speak|talk)|do not (speak|talk)|no (voice|talk|talking)|mute|mute (yourself|your voice)|text only|reply in text|no dey talk|ma soro|e ma soro|ma soro mo)${P}$`)],
  ["unmute", new RegExp(`${LEAD}(speak to me|talk to me|you can (speak|talk)( now)?|turn on (your )?voice|turn (your )?voice on|start (speaking|talking)|use (your )?voice|unmute|dey talk|soro|e soro)${P}$`)],
  ["slower", new RegExp(`${LEAD}((speak|talk|say it) (more |a bit |small )?(slow|slower|slowly)|slow down|(speak|talk) small small|e rora so|rora so|e ma so kiakia)${P}$`)],
  ["repeat", new RegExp(`${LEAD}(repeat|repeat (it|that|am|yourself)|say (it|that) again|come again|talk am again|talk (it|that) again|wetin you talk|tun so|e tun so|tun so o|e tun un so)${P}$`)],
  ["stop", new RegExp(`${LEAD}(stop|stop (it|am|talking|speaking)|be quiet|keep quiet|quiet|shh+|silence|enough|that s enough|o to|o ti to|dake|e dake)${P}$`)],
];

export function voiceCommand(text: string): VoiceCommand | null {
  const s = normalizeUtterance(text);
  if (!s || s.length > 40) return null;
  for (const [cmd, re] of RULES) if (re.test(s)) return cmd;
  return null;
}
