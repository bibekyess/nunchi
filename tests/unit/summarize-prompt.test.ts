import { describe, expect, it } from 'vitest';
import {
  buildMergeMessages,
  buildSummarizeMessages,
  chunkLines,
  formatLine,
} from '@/lib/prompts/summarize';

const input = {
  glossary: [{ term: '지민', translation: 'Jimin' }, { term: '누리' }],
  meetingContext: 'Weekly product sync',
  outputLang: 'en' as const,
};

describe('summarize prompt', () => {
  it('formats lines with and without a translation', () => {
    expect(formatLine({ seq: 3, sourceText: ' 안녕하세요 ', translation: 'Hello ' })).toBe(
      '[3] 안녕하세요 => Hello',
    );
    expect(formatLine({ seq: 4, sourceText: 'Hi' })).toBe('[4] Hi');
  });

  it('builds the plan prompt with language, sections, glossary and context', () => {
    const [system, user] = buildSummarizeMessages(input, ['[0] 네 => Yes']);
    expect(system.role).toBe('system');
    expect(system.content).toContain('do not invent facts');
    expect(system.content).toContain('Write in English.');
    expect(system.content).toContain('## Action items');
    expect(system.content).not.toContain('part');
    expect(user.content).toContain('Meeting context: Weekly product sync');
    expect(user.content).toContain('Glossary: 지민 → Jimin, 누리');
    expect(user.content).toMatch(/Transcript \(original => translation\):\n\[0\] 네 => Yes$/);
  });

  it('writes in Korean when asked and says which part it is', () => {
    const [system] = buildSummarizeMessages({ ...input, outputLang: 'ko' }, ['x'], {
      index: 1,
      total: 3,
    });
    expect(system.content).toContain('Write in Korean.');
    expect(system.content).toContain('part 2 of 3');
  });

  it('changes the format with the style, but keeps detail in the parts of a brief one', () => {
    const brief = { ...input, style: 'brief' as const };
    expect(buildSummarizeMessages(brief, ['x'])[0].content).not.toContain('## Key points');
    const [part] = buildSummarizeMessages(brief, ['x'], { index: 0, total: 2 });
    expect(part.content).toContain('## Key points');
    expect(buildMergeMessages(brief, ['A', 'B'])[0].content).toContain('3-5 short bullets');
    expect(buildMergeMessages(brief, ['A', 'B'], false)[0].content).toContain('## Key points');
    const [detailed] = buildSummarizeMessages({ ...input, style: 'detailed' }, ['x']);
    expect(detailed.content).toContain('## Discussion');
  });

  it('puts instructions in every step, under the language and no-invention rules', () => {
    const asked = { ...input, instructions: ' List every deadline. ' };
    const prompts = [
      buildSummarizeMessages(asked, ['x']),
      buildSummarizeMessages(asked, ['x'], { index: 0, total: 2 }),
      buildMergeMessages(asked, ['A', 'B']),
    ].map(([system]) => system.content);
    for (const system of prompts) {
      expect(system).toContain('<instructions>\nList every deadline.\n</instructions>');
      expect(system).toMatch(/write in English and do not invent facts\.$/);
    }
    expect(prompts[1]).toContain('for the final summary');
    expect(
      buildSummarizeMessages({ ...input, instructions: '  ' }, ['x'])[0].content,
    ).not.toContain('<instructions>');
  });

  it('merges partial summaries in order', () => {
    const [system, user] = buildMergeMessages({ ...input, glossary: [] }, ['A ', 'B']);
    expect(system.content).toContain('single summary of the whole meeting');
    expect(user.content).toContain('Glossary: (none)');
    expect(user.content).toContain('### Part 1\nA\n\n### Part 2\nB');
  });

  it('chunks by size without splitting lines', () => {
    const lines = ['a'.repeat(40), 'b'.repeat(40), 'c'.repeat(40), 'd'.repeat(200)];
    expect(chunkLines(lines, 100)).toEqual([[lines[0], lines[1]], [lines[2]], [lines[3]]]);
    expect(chunkLines(lines)).toEqual([lines]);
    expect(chunkLines([])).toEqual([]);
  });
});
