import { samplesToMs } from '@/lib/audio/wav';
import { isAutoLang, type Lang } from '@/lib/languages';
import type { TranscriptionResult } from '@/lib/types';
import { detectScript } from './detect-script';
import type { SpeechModel } from './models';

/** Language assumed when auto-detect lands outside the supported set. */
export const FALLBACK_LANG = 'ko' as const;

/** Below this, Whisper's language guess is unreliable ("네." heard as English). */
export const SHORT_CLIP_MS = 2500;

/**
 * Below this, Cohere Transcribe often hears Korean as another language (measured for SamuGen).
 * What `shortClipHintMs` should be for a server that doesn't detect the language.
 */
export const NO_DETECTION_HINT_MS = 1500;

export interface TranscribeRequest {
  language: Lang | 'auto';
  prompt?: string;
  words?: boolean;
  /** The previous line's language; after Korean, a short clip heard as English is checked. */
  hint?: Lang;
  /** A live draft of a line still being spoken: one call, no retries (the final corrects it). */
  partial?: boolean;
  /**
   * For servers that can't detect the language: a clip shorter than this after a Korean line is
   * sent as Korean from the start. 0 (default) = off, right for Whisper.
   */
  shortClipHintMs?: number;
  signal?: AbortSignal;
}

/**
 * Why a second call ran: an unsupported language (always replaced), or a short clip heard as
 * another language after a Korean line (hint-used / hint-kept: which answer scored higher).
 */
export type FallbackKind = 'unsupported' | 'hint-used' | 'hint-kept';

export interface TranscribeOutcome {
  result: TranscriptionResult;
  /** Duration of the first transcription call. */
  firstMs: number;
  /** Duration of the fallback call, when one ran. */
  fallbackMs?: number;
  fallback?: FallbackKind;
}

/** Whisper's mean log-probability over segments; undefined when the server gives none. */
function confidence(result: TranscriptionResult): number | undefined {
  const { segments } = result;
  if (!segments.length) return undefined;
  return segments.reduce((sum, s) => sum + s.avgLogprob, 0) / segments.length;
}

/**
 * Transcribes a clip. Whisper often mislabels short clips (e.g. "네.") as Japanese or English.
 * An unsupported guess is retried in Korean. A short clip heard as another language right after
 * a Korean line is retried in Korean too, and the more confident answer is kept.
 *
 * Servers that report no language (Cohere Transcribe) have it read off the text. They also give no
 * scores, so the second check never runs for them; `shortClipHintMs` covers short clips instead.
 */
export async function transcribeWithFallback(
  speech: SpeechModel,
  audio: Float32Array,
  { language, prompt, words, hint, partial, shortClipHintMs = 0, signal }: TranscribeRequest,
): Promise<TranscribeOutcome> {
  const clipMs = samplesToMs(audio.length);
  // Only Korean is ever assumed: English speech sent as Korean still comes back as English, but
  // Korean speech sent as English comes back as English text, which nothing here could catch.
  const assumed = language === 'auto' && hint === FALLBACK_LANG && clipMs < shortClipHintMs;
  const forced = assumed ? FALLBACK_LANG : language === 'auto' ? undefined : language;
  let t0 = performance.now();
  const result = await speech.transcribe(audio, { language: forced, prompt, words, signal });
  const firstMs = Math.round(performance.now() - t0);
  if (language !== 'auto' || result.text === '') return { result, firstMs };
  // Servers echo a language they were given, so an assumed one is read off the text too.
  if (assumed || !result.language) {
    result.language = detectScript(result.text);
    // No letters ("2026"): most likely the previous line's language, and nothing to correct.
    if (!result.language) {
      if (isAutoLang(hint)) result.language = hint;
      return { result, firstMs };
    }
  }
  // Korean was already tried, and a draft isn't worth a second call.
  if (assumed || partial) return { result, firstMs };

  // Auto mode is Korean ↔ English only: Nepali, Hindi, Japanese... are retried as Korean.
  const unsupported = !isAutoLang(result.language);
  // Only the failure seen in practice (Korean heard as English): checking every disagreement
  // would also turn a correct "네." after an English line into "Yes.".
  const doubted =
    hint === FALLBACK_LANG &&
    result.language !== hint &&
    clipMs < SHORT_CLIP_MS &&
    confidence(result) !== undefined;
  if (!unsupported && !doubted) return { result, firstMs };

  t0 = performance.now();
  const retried = await speech.transcribe(audio, {
    language: FALLBACK_LANG,
    prompt,
    words,
    signal,
  });
  const fallbackMs = Math.round(performance.now() - t0);
  if (unsupported) {
    // The echoed "ko" says nothing: English speech sent as Korean comes back as English.
    const heard = detectScript(retried.text);
    retried.language = isAutoLang(heard) ? heard : FALLBACK_LANG;
    return { result: retried, firstMs, fallbackMs, fallback: 'unsupported' };
  }
  retried.language ??= FALLBACK_LANG;

  // Strictly better: servers that omit scores report 0 for both, and then the first guess stays.
  const better = (confidence(retried) ?? -Infinity) > confidence(result)!;
  return better
    ? { result: retried, firstMs, fallbackMs, fallback: 'hint-used' }
    : { result, firstMs, fallbackMs, fallback: 'hint-kept' };
}
