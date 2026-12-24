import type { ChatMessage } from '@/lib/core/models';
import type { GlossaryEntry } from '@/lib/types';
import { digitsForKoreanNumbers } from './korean-numbers';
import type { DeviceLang } from './protocol';
import { checkWeekdays } from './weekdays';

const ONLY =
  'Note that you should only output the translated result without any additional explanation:';

/** The wording from Hy-MT3's own card. Without "polite", it often answers in casual Korean. */
const PROMPT: Record<DeviceLang, string> = {
  ko: `Translate the following text into English. ${ONLY}`,
  en: `Translate the following text into Korean, using polite business Korean (합니다체). ${ONLY}`,
};

/** Glossary terms said in this line, in the card's wording. Either side may be the one spoken. */
function terminology(text: string, glossary: GlossaryEntry[]): string {
  const said = (term: string) => text.toLowerCase().includes(term.toLowerCase());
  const lines = glossary.flatMap(({ term, translation }) => {
    if (!term || !translation) return [];
    if (said(term)) return [`${term} translates to ${translation}`];
    return said(translation) ? [`${translation} translates to ${term}`] : [];
  });
  return lines.length ? `Reference the following translations:\n${lines.join('\n')}\n\n` : '';
}

export function translationMessages(
  text: string,
  from: DeviceLang,
  glossary: GlossaryEntry[],
): ChatMessage[] {
  const source = from === 'ko' ? digitsForKoreanNumbers(text) : text;
  return [{ role: 'user', content: `${terminology(text, glossary)}${PROMPT[from]}\n\n${source}` }];
}

/**
 * Room for any real translation of `text`, but not for a rambling answer: one runaway line would
 * hold up every line behind it.
 */
export const maxTranslationTokens = (text: string) => Math.min(400, 40 + text.length * 2);

/** Puts right what the model is known to get wrong. */
export const correctTranslation = (source: string, translation: string, from: DeviceLang) =>
  checkWeekdays(source, translation, from).text;
