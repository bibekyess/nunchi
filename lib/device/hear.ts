import { samplesToMs } from '@/lib/audio/wav';
import { detectScript } from '@/lib/core/detect-script';
import type { DeviceLang, SpokenLang, Transcript } from './protocol';
import { transcribe } from './runtime';

/** Shorter clips are heard as Korean and as English: detection often picks a third language. */
export const HEAR_BOTH_MS = 4000;

/**
 * How much surer the other language must be to beat the previous line's. On 52 one-second clips,
 * detection got 37 languages right, this 46 when the speaker's language stayed the same and 34
 * when it changed. From two seconds on it hardly matters.
 */
const SAME_LANGUAGE_BONUS = 0.3;

export interface Heard {
  text: string;
  /** Missing when the text has no letters and nothing was said before it. */
  language?: DeviceLang;
}

const writtenIn = (text: string): DeviceLang | undefined => {
  const script = detectScript(text);
  return script === 'other' ? undefined : script;
};

/** The surest transcript that is really in Korean or English, or null when none is. */
export function pickTranscript(heard: Transcript[], previous?: string): Heard | null {
  let best: (Heard & { score: number }) | null = null;
  for (const { text, confidence } of heard) {
    // Read off the text: English speech heard "as Korean" often still comes back in English.
    const language = writtenIn(text);
    if (!language) continue;
    const score = confidence + (language === previous ? SAME_LANGUAGE_BONUS : 0);
    if (!best || score > best.score) best = { text, language, score };
  }
  return best && { text: best.text, language: best.language };
}

/** Transcribes a clip. `previous` is the language of the line before, when detecting. */
export async function hearClip(
  audio: Float32Array,
  lang: SpokenLang,
  previous?: string,
  signal?: AbortSignal,
): Promise<Heard> {
  const hear = (langs: SpokenLang[]) => transcribe({ audio, langs }, signal);
  if (lang !== 'auto') return { text: (await hear([lang]))[0].text, language: lang };

  const short = samplesToMs(audio.length) < HEAR_BOTH_MS;
  let heard = await hear(short ? ['ko', 'en'] : ['auto']);
  if (!short && detectScript(heard[0].text) === 'other') heard = await hear(['ko', 'en']);

  const known = previous === 'ko' || previous === 'en' ? previous : undefined;
  return pickTranscript(heard, known) ?? { text: heard[0].text, language: known };
}
