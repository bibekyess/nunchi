import {
  buildMergeMessages,
  buildSummarizeMessages,
  chunkLines,
  formatLine,
  type SummarizePromptInput,
  type SummaryLine,
} from '@/lib/prompts/summarize';
import { ThinkStripper } from '@/lib/core/think-stripper';
import { mapLimit } from '@/lib/util/concurrency';
import type { ChatMessage, ChatModel, ChatStream } from './models';

export const SUMMARY_TOKENS = 1500;
export const PART_TOKENS = 800;
/** Detailed minutes, or instructions that may ask for more, get twice the room. */
const ROOMY = 2;
/** Added to a summary's tokens when the model thinks first: reasoning counts towards them. */
export const THINKING_TOKENS = 6000;
/** Summaries are long generations; the default model timeout is meant for translations. */
export const SUMMARY_TIMEOUT_MS = 180_000;
/** Longest wait for a summary's first words when the model thinks first. */
export const THINKING_FIRST_PIECE_MS = 600_000;
/**
 * Most transcript text (originals plus translations) the server summarizes in one request.
 * A two-hour meeting is about 1,500 lines and 180,000 characters; this allows about three
 * hours of dense talk, i.e. at most ~13 parts, instead of hundreds of LLM calls.
 */
export const SUMMARY_MAX_CHARS = 300_000;
export const SUMMARY_TOO_LONG_MESSAGE = `The transcript is too long to summarize (over ${SUMMARY_MAX_CHARS.toLocaleString('en')} characters).`;
const PART_CONCURRENCY = 2;

/** Formatted transcript lines in speech order, blank ones dropped. */
export function summaryLines(utterances: SummaryLine[]): string[] {
  return [...utterances]
    .filter((u) => u.sourceText.trim())
    .sort((a, b) => a.seq - b.seq)
    .map(formatLine);
}

/** Characters of transcript text (originals plus translations), checked against the cap. */
export function transcriptChars(utterances: SummaryLine[]): number {
  return utterances.reduce((n, u) => n + u.sourceText.length + (u.translation?.length ?? 0), 0);
}

export interface SummaryRun {
  /** Summary markdown as it arrives, reasoning removed. */
  text: AsyncIterable<string>;
  /** Stops the upstream request. */
  abort(): void;
}

export interface SummaryRunOptions {
  signal?: AbortSignal;
  /**
   * Splits the transcript into smaller parts than usual, for a model with less room. Their
   * summaries are then merged two at a time until they fit too.
   */
  chunkChars?: number;
  /** Think before writing the final summary (never for the parts of a long transcript). */
  thinking?: boolean;
  /** Called after a long transcript's parts are summarized, before the merge starts. */
  onPartsDone?: (count: number, ms: number) => void;
}

function stripAll(text: string): string {
  const stripper = new ThinkStripper();
  return (stripper.push(text) + stripper.flush()).trim();
}

async function complete(
  chat: ChatModel,
  messages: ChatMessage[],
  maxTokens: number,
  signal?: AbortSignal,
) {
  const content = await chat.complete(messages, {
    temperature: 0.2,
    maxTokens,
    signal,
    timeoutMs: SUMMARY_TIMEOUT_MS,
  });
  return stripAll(content);
}

/**
 * Opens a streamed summary of formatted `lines` (see `summaryLines`). A transcript longer than
 * one chunk is summarized in parts first (not streamed), then the merge is streamed. Resolves
 * once the final stream is open.
 */
export async function startSummary(
  chat: ChatModel,
  input: SummarizePromptInput,
  lines: string[],
  { signal, chunkChars, thinking = false, onPartsDone }: SummaryRunOptions = {},
): Promise<SummaryRun> {
  const chunks = chunkLines(lines, chunkChars);
  // A model that needs smaller parts has no room for longer answers either.
  const roomy = !chunkChars && (input.style === 'detailed' || !!input.instructions?.trim());
  const scale = roomy ? ROOMY : 1;
  let messages: ChatMessage[];
  if (chunks.length === 1) {
    messages = buildSummarizeMessages(input, chunks[0]);
  } else {
    const t0 = performance.now();
    // A few parts at a time, keeping their order.
    let partSummaries = await mapLimit(chunks, PART_CONCURRENCY, (chunk, i) =>
      complete(
        chat,
        buildSummarizeMessages(input, chunk, { index: i, total: chunks.length }),
        PART_TOKENS * scale,
        signal,
      ),
    );
    onPartsDone?.(chunks.length, Math.round(performance.now() - t0));
    while (chunkChars && partSummaries.length > 2 && partSummaries.join('').length > chunkChars) {
      const pairs = Array.from({ length: Math.ceil(partSummaries.length / 2) }, (_, i) =>
        partSummaries.slice(i * 2, i * 2 + 2),
      );
      partSummaries = await mapLimit(pairs, PART_CONCURRENCY, async (pair) =>
        pair.length === 1
          ? pair[0]
          : complete(chat, buildMergeMessages(input, pair, false), PART_TOKENS, signal),
      );
    }
    messages = buildMergeMessages(input, partSummaries);
  }

  const upstream: ChatStream = await chat.stream(messages, {
    temperature: 0.2,
    maxTokens: SUMMARY_TOKENS * scale + (thinking ? THINKING_TOKENS : 0),
    thinking,
    signal,
    timeoutMs: SUMMARY_TIMEOUT_MS,
  });

  async function* text() {
    const stripper = new ThinkStripper();
    for await (const delta of upstream) {
      const out = stripper.push(delta);
      if (out) yield out;
    }
    const tail = stripper.flush();
    if (tail) yield tail;
  }

  return { text: text(), abort: () => upstream.abort() };
}
