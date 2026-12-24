const DIGITS = '영일이삼사오육칠팔구';
const SMALL: Record<string, number> = { 십: 10, 백: 100, 천: 1000 };
const LARGE: Record<string, number> = { 만: 1e4, 억: 1e8, 조: 1e12 };

// Number words are also everyday syllables (이만 = "for now", 구조 = "structure", 천장 = "ceiling"),
// so one only counts when a counter follows, and the risky ones only before money or people.
const RISKY = /^(?:[십백천만억조]|[이일]만|[이사]천)$/;
const STRICT = /^\s?(?:원|명|달러)/;
const NUMBER =
  /(?<![가-힣\d])(?:[일이삼사오육칠팔구십백천]*[만억조]\s?)*[일이삼사오육칠팔구십백천]*/g;
const COUNTER =
  /^\s?(?:원|명|달러|엔|유로|개|건|대|번|장|년|배|톤|점|분|시간|퍼센트|프로|킬로|미터)(?=$|[^가-힣]|인 |[은는이가을를에도만과와로으정짜씩입쯤밖까부]|의 )/;

/** 이억오천만 → 250000000. Null for anything that isn't a well-formed number. */
function parse(word: string): number | null {
  let total = 0;
  let group = 0;
  let digit = 0;
  let lastLarge = Infinity;
  let lastSmall = Infinity;
  for (const c of word) {
    if (DIGITS.includes(c)) {
      if (digit) return null;
      digit = DIGITS.indexOf(c);
    } else if (SMALL[c]) {
      if (SMALL[c] >= lastSmall) return null;
      lastSmall = SMALL[c];
      group += (digit || 1) * SMALL[c];
      digit = 0;
    } else {
      if (LARGE[c] >= lastLarge) return null;
      lastLarge = LARGE[c];
      total += (group + digit || 1) * LARGE[c];
      group = digit = 0;
      lastSmall = Infinity;
    }
  }
  return total + group + digit;
}

/** 250000000 → 2억 5000만, which translation models read correctly. */
function format(value: number): string {
  const parts: string[] = [];
  for (const [unit, size] of [
    ['조', 1e12],
    ['억', 1e8],
    ['만', 1e4],
    ['', 1],
  ] as const) {
    const n = Math.floor(value / size) % 1e4;
    if (n) parts.push(`${n}${unit}`);
  }
  return parts.join(' ');
}

/**
 * Writes spelled-out Korean amounts as digits (이억 오천만 원 → 2억 5000만 원). Small translation
 * models often get the spelled-out ones wrong. Only for the text being translated, not the caption.
 */
export function digitsForKoreanNumbers(text: string): string {
  return text.replace(NUMBER, (match, offset: number) => {
    const word = match.replace(/\s/g, '');
    if (!/[십백천만억조]/.test(word) || /^.조$/.test(word)) return match;
    const trailing = match.match(/\s$/)?.[0] ?? '';
    const rest = trailing + text.slice(offset + match.length);
    if (!COUNTER.test(rest) || (RISKY.test(word) && !STRICT.test(rest))) return match;
    const value = parse(word);
    return value === null ? match : format(value) + trailing;
  });
}
