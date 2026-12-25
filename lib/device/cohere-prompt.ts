import type { SpokenLang } from './protocol';

/** Ends the transcript. */
export const COHERE_END = 3;

// Token ids from the model's cohere.json: decoder start, start of context, start of transcript,
// punctuation on, then "verbatim" and the language.
const PREFIX = [13764, 7, 4, 5];
const VERBATIM = 221;
const LANGUAGE: Record<SpokenLang, number> = { ko: 110, en: 62, auto: 21 };

export const coherePrompt = (lang: SpokenLang): number[] => [...PREFIX, VERBATIM, LANGUAGE[lang]];

/** The most likely next token, from the last `vocab` scores, and its log probability. */
export function topToken(logits: ArrayLike<number>, vocab: number) {
  const offset = logits.length - vocab;
  let token = 0;
  for (let i = 1; i < vocab; i++) if (logits[offset + i] > logits[offset + token]) token = i;
  const top = logits[offset + token];
  let sum = 0;
  for (let i = 0; i < vocab; i++) sum += Math.exp(logits[offset + i] - top);
  return { token, logProb: -Math.log(sum) };
}
