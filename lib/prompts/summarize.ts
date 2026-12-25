import type { ChatMessage } from '@/lib/core/models';
import { langName, type Lang } from '@/lib/languages';
import type { SummaryStyle } from '@/lib/summary-options';
import type { GlossaryEntry } from '@/lib/types';
import { formatGlossary } from './glossary';

/** Transcripts longer than this are summarized in parts, then the parts are merged. */
export const CHUNK_CHARS = 24_000;

export interface SummaryLine {
  seq: number;
  sourceText: string;
  translation?: string;
}

export interface SummarizePromptInput {
  glossary: GlossaryEntry[];
  meetingContext?: string;
  outputLang: Lang;
  /** Standard when absent. */
  style?: SummaryStyle;
  /** The reader's own instructions; they win over the style's format. */
  instructions?: string;
}

const ACTION_ITEMS = '## Action items ("- [ ] owner: task" when an owner is stated)';
const OMIT_EMPTY = 'Omit a section if it would be empty.';

const FORMATS: Record<SummaryStyle, string[]> = {
  standard: [
    'Use markdown with these sections:',
    '## Overview (2-3 sentences)',
    '## Key points (bullets)',
    '## Decisions',
    ACTION_ITEMS,
    '## Open questions',
    OMIT_EMPTY,
  ],
  brief: [
    'Use markdown: one sentence on what the meeting was about, then 3-5 short bullets with what matters most (outcomes, decisions, next steps). No headings.',
  ],
  actions: [
    'Cover only what was decided and what has to happen next. Use markdown with these sections:',
    '## Action items ("- [ ] owner: task (deadline)", with the owner and deadline only when stated)',
    '## Decisions',
    '## Open questions',
    `${OMIT_EMPTY} If all are empty, say so in one sentence.`,
  ],
  detailed: [
    'Write detailed minutes. Use markdown with these sections:',
    '## Overview (2-3 sentences)',
    '## Discussion (a ### heading per topic, in the order discussed, with bullets for the points made, reasons, names and numbers)',
    '## Decisions (with the reason when stated)',
    ACTION_ITEMS,
    '## Open questions',
    OMIT_EMPTY,
  ],
};

function formatRules(style: SummaryStyle = 'standard'): string {
  return `${FORMATS[style].join('\n')}\nUse glossary spellings for names.`;
}

/** The reader's instructions, or '' when there are none. */
function instructionRules({ instructions, outputLang }: SummarizePromptInput, isPart: boolean) {
  const text = instructions?.trim();
  if (!text) return '';
  return [
    isPart
      ? 'The reader gave these instructions for the final summary. Keep every detail it will need to follow them; leave its length and layout for later:'
      : "Follow the reader's instructions below. Where they differ from the format above (sections, length, tone, focus), they win:",
    `<instructions>\n${text}\n</instructions>`,
    `Whatever they say, write in ${langName(outputLang)} and do not invent facts.`,
  ].join('\n');
}

function contextLine(meetingContext?: string): string {
  return meetingContext?.trim() ? `Meeting context: ${meetingContext.trim()}\n\n` : '';
}

export function formatLine(line: SummaryLine): string {
  const source = line.sourceText.trim();
  const translation = line.translation?.trim();
  return translation ? `[${line.seq}] ${source} => ${translation}` : `[${line.seq}] ${source}`;
}

/** Splits formatted lines into chunks of at most `maxChars` (a longer single line stays whole). */
export function chunkLines(lines: string[], maxChars = CHUNK_CHARS): string[][] {
  const chunks: string[][] = [];
  let current: string[] = [];
  let size = 0;
  for (const line of lines) {
    if (current.length && size + line.length + 1 > maxChars) {
      chunks.push(current);
      current = [];
      size = 0;
    }
    current.push(line);
    size += line.length + 1;
  }
  if (current.length) chunks.push(current);
  return chunks;
}

/**
 * Summary of a transcript or of one part of it. `part` is set when the transcript was split,
 * so the model knows it is seeing an excerpt.
 */
export function buildSummarizeMessages(
  input: SummarizePromptInput,
  lines: string[],
  part?: { index: number; total: number },
): ChatMessage[] {
  const system = [
    'You summarize meeting transcripts. The transcript was produced by speech recognition and machine translation, so expect errors; do not invent facts.',
    part
      ? `This is part ${part.index + 1} of ${part.total} of one meeting. Summarize only this part; it will be merged with the others later.`
      : '',
    // A brief part would lose details before the merge can weigh them.
    `Write in ${langName(input.outputLang)}. ${formatRules(part && input.style === 'brief' ? 'standard' : input.style)}`,
    instructionRules(input, part !== undefined),
  ]
    .filter(Boolean)
    .join('\n');

  const user = `${contextLine(input.meetingContext)}Glossary: ${formatGlossary(input.glossary, ', ')}\n\nTranscript (original => translation):\n${lines.join('\n')}`;

  return [
    { role: 'system', content: system },
    { role: 'user', content: user },
  ];
}

/**
 * Merges the summaries of consecutive parts into one summary of the whole meeting. `final` is
 * false for a merge whose result is merged again.
 */
export function buildMergeMessages(
  input: SummarizePromptInput,
  partials: string[],
  final = true,
): ChatMessage[] {
  const system = [
    'You combine partial summaries of one meeting, given in order, into a single summary of the whole meeting. Merge duplicates, keep every decision and action item, and do not invent facts.',
    `Write in ${langName(input.outputLang)}. ${formatRules(!final && input.style === 'brief' ? 'standard' : input.style)}`,
    instructionRules(input, !final),
  ]
    .filter(Boolean)
    .join('\n');

  const parts = partials.map((p, i) => `### Part ${i + 1}\n${p.trim()}`).join('\n\n');
  const user = `${contextLine(input.meetingContext)}Glossary: ${formatGlossary(input.glossary, ', ')}\n\nPartial summaries:\n${parts}`;

  return [
    { role: 'system', content: system },
    { role: 'user', content: user },
  ];
}
