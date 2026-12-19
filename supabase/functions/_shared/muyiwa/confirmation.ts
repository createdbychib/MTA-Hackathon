// Deterministic checks for a spoken or typed decision on a pending proposal.
//
// Confirmation moves money, so it is deliberately strict: the WHOLE utterance
// must be an explicit yes/save phrase. Anything with a negation, a condition or
// extra content ("yes but make it 40k", "okay", "maybe", "I think so") is not a
// confirmation. The model's own "confirm" label is never enough on its own.

/** Lowercase, strip tone marks/diacritics and punctuation, collapse spaces. */
export function normalizeUtterance(text: string): string {
  return text
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[ọ]/g, "o")
    .replace(/[ẹ]/g, "e")
    .replace(/[ṣ]/g, "s")
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

const AFFIRM = "(yes|yeah|yep|yes o|yes sir|yes ma|beeni|bee ni|ehen|en hen|oya|o ya|na so|e correct|i confirm)";
const PLEASE = "(please|abeg|jowo|e jowo|o|now|sir|ma|muyiwa)";
const OBJECT = "(it|am|that|this|o|the (sale|expense|payment|repayment|customer|record|transaction))";
const ACTION =
  `(confirm|confirm ${OBJECT}|save|save ${OBJECT}|record ${OBJECT}|go ahead|go ahead and save ${OBJECT}|make you save am|make you confirm am|fi pamo|fi si pamo|fi pamo o|jerisi|jerisi i)`;

// [Muyiwa,] [affirm] [please] [action] [please]   — at least one of affirm/action.
const CONFIRM_RE = new RegExp(
  `^(muyiwa )?(${AFFIRM}( ${PLEASE})?( ${ACTION})?|${ACTION})( ${PLEASE})*$`,
);

const BLOCKERS =
  /\b(no|not|don t|dont|never|but|change|wait|instead|make it|rara|ma se|maa se|abi|maybe|think|later|why|how|what|cancel|stop)\b/;

/** True only for an explicit, unconditional confirmation of the pending proposal. */
export function isExplicitConfirmation(text: string): boolean {
  const s = normalizeUtterance(text);
  if (!s || s.length > 60) return false;
  if (BLOCKERS.test(s)) return false;
  return CONFIRM_RE.test(s);
}

const CANCEL_RE =
  /^(muyiwa )?(no|nope|no no|no cancel (it|that|am)|cancel|cancel (it|that|am|this|the (sale|expense|payment|repayment|record))|forget it|never mind|nevermind|leave am|leave it|no be am|no cancel am|rara|rara o|fi sile|e fi sile|fagile|fagile e|fagile re|no don t save (it|am)|don t save (it|am)|do not save (it|that))( (please|abeg|jowo|o|now))*$/;

/** True for an explicit cancellation / refusal. */
export function isExplicitCancellation(text: string): boolean {
  const s = normalizeUtterance(text);
  return s.length > 0 && s.length <= 60 && CANCEL_RE.test(s);
}
