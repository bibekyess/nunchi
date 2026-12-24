/** Share of the letters that must be Hangul for a text to count as Korean. */
const KOREAN_SHARE = 0.3;
/** A Hangul syllable spells about what two Latin letters do. */
const HANGUL_WEIGHT = 2;

/**
 * The language of a transcript read off its letters, for servers that don't report one (Cohere
 * Transcribe answers "auto"): Korean, English, or 'other' when another script dominates (Arabic,
 * Han, kana...). Korean sentences often carry English terms ("오늘 meeting에서 deployment 얘기했어"),
 * so well under half Hangul is still Korean. Undefined when there are no letters.
 */
export function detectScript(text: string): 'ko' | 'en' | 'other' | undefined {
  let hangul = 0;
  let latin = 0;
  let other = 0;
  for (const ch of text) {
    if (!/\p{L}/u.test(ch)) continue;
    if (/\p{Script=Hangul}/u.test(ch)) hangul++;
    else if (/\p{Script=Latin}/u.test(ch)) latin++;
    else other++;
  }
  if (hangul + latin + other === 0) return undefined;
  if (other > hangul && other > latin) return 'other';
  const korean = hangul * HANGUL_WEIGHT;
  return korean / (korean + latin + other) >= KOREAN_SHARE ? 'ko' : 'en';
}
