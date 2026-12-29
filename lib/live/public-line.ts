import type { Utterance } from '@/lib/types';
import { MAX_SOURCE_CHARS, MAX_TRANSLATION_CHARS, type LiveLine } from './contract';

/** The part of a line viewers may see: never why it failed, nor text judged not to be speech. */
export function toLiveLine(u: Utterance): LiveLine {
  const base = { id: u.id, seq: u.seq, durationMs: Math.max(0, u.durationMs), status: u.status };
  if (u.status === 'skipped') return base;
  return {
    ...base,
    sourceLang: u.sourceLang,
    targetLang: u.targetLang,
    sourceText: u.sourceText?.slice(0, MAX_SOURCE_CHARS),
    translation: u.translation?.slice(0, MAX_TRANSLATION_CHARS),
    draft: u.status === 'transcribing' ? u.draft?.slice(0, MAX_SOURCE_CHARS) : undefined,
  };
}

/** A viewer's copy of a line, for the same transcript components the host uses. */
export function toUtterance(line: LiveLine, sessionId: string): Utterance {
  return { ...line, sessionId, startedAt: 0 };
}
