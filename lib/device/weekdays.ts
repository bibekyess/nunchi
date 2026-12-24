import type { DeviceLang } from './protocol';

const DAYS: Record<DeviceLang, string[]> = {
  ko: ['월요일', '화요일', '수요일', '목요일', '금요일', '토요일', '일요일'],
  en: ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'],
};

const daysIn = (text: string, lang: DeviceLang) =>
  DAYS[lang].flatMap((day, i) => (text.toLowerCase().includes(day.toLowerCase()) ? [i] : []));

/**
 * The translation model sometimes changes the day (화요일 오후 세 시 → "Wednesday"). With one day on
 * each side the right one is certain, so it is put back; anything less clear is left and reported.
 */
export function checkWeekdays(source: string, translation: string, from: DeviceLang) {
  const to = from === 'ko' ? 'en' : 'ko';
  const said = daysIn(source, from);
  const got = daysIn(translation, to);
  if (said.length === 0 || said.join() === got.join()) return { text: translation, unsure: false };
  if (said.length === 1 && got.length === 1) {
    const wrong = new RegExp(DAYS[to][got[0]], 'gi');
    return { text: translation.replace(wrong, DAYS[to][said[0]]), unsure: false };
  }
  return { text: translation, unsure: true };
}
