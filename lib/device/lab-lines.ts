/** One line in the lab. Times are ms after the line ended (the speech detector handed it over). */
export interface LabLine {
  id: number;
  audioMs: number;
  /** performance.now() when the line ended. */
  endedAt: number;
  captionMs?: number;
  translationFirstMs?: number;
  translationMs?: number;
  caption: string;
  translation: string;
  error?: string;
}

/** `at` is performance.now() when it happened. */
export type LabAction =
  | { type: 'add'; line: Pick<LabLine, 'id' | 'audioMs' | 'endedAt'> }
  | { type: 'caption'; id: number; text: string; at: number }
  /** The translation so far, or all of it once `done`. */
  | { type: 'translation'; id: number; text: string; done: boolean; at: number }
  | { type: 'error'; id: number; message: string }
  | { type: 'clear' };

export function labReducer(lines: LabLine[], action: LabAction): LabLine[] {
  if (action.type === 'clear') return [];
  if (action.type === 'add') return [...lines, { ...action.line, caption: '', translation: '' }];
  return lines.map((line) => {
    if (line.id !== action.id) return line;
    if (action.type === 'error') return { ...line, error: action.message };
    const ms = action.at - line.endedAt;
    if (action.type === 'caption') return { ...line, caption: action.text, captionMs: ms };
    return {
      ...line,
      translation: action.text,
      translationFirstMs: line.translationFirstMs ?? (action.text ? ms : undefined),
      translationMs: action.done ? ms : undefined,
    };
  });
}

/** A line with nothing left to run. */
export const isFinished = (l: LabLine) =>
  l.error !== undefined ||
  l.translationMs !== undefined ||
  (l.captionMs !== undefined && !l.caption);

export function median(values: (number | undefined)[]): number | null {
  const sorted = values.filter((v) => v !== undefined).sort((a, b) => a - b);
  if (sorted.length === 0) return null;
  const mid = sorted.length >> 1;
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

export const seconds = (ms: number | null | undefined) =>
  ms === null || ms === undefined ? '–' : `${(ms / 1000).toFixed(1)} s`;

const TIMES = [
  ['Caption', 'captionMs'],
  ['Translation starts', 'translationFirstMs'],
  ['Translation', 'translationMs'],
] as const satisfies readonly (readonly [string, keyof LabLine])[];

/** Timings as a Markdown table, for the plan. Never includes what was said. */
export function timingsMarkdown(
  lines: LabLine[],
  about: { gpu: string; captions: string; pauseMs: number },
): string {
  const row = (cells: string[]) => `| ${cells.join(' | ')} |`;
  const errors = lines.filter((l) => l.error).length;
  return [
    `GPU: ${about.gpu}. Captions: ${about.captions}. ${lines.length} lines, ${errors} failed.`,
    `Times start when a line ends, ${seconds(about.pauseMs)} after the last word.`,
    '',
    row(['Line', 'Length', ...TIMES.map(([name]) => name)]),
    row(['---', '---', ...TIMES.map(() => '---')]),
    ...lines.map((l, i) =>
      row([`${i + 1}`, seconds(l.audioMs), ...TIMES.map(([, key]) => seconds(l[key]))]),
    ),
    row([
      'Median',
      seconds(median(lines.map((l) => l.audioMs))),
      ...TIMES.map(([, key]) => seconds(median(lines.map((l) => l[key])))),
    ]),
  ].join('\n');
}
