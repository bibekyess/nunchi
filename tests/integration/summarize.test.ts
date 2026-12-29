import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { POST } from '@/app/api/summarize/route';
import { resetEnvCache } from '@/lib/server/env';
import { resetLlmClient } from '@/lib/server/llm';
import { chatJson, chatStream, LLM, TEST_ENV } from './helpers';

const server = setupServer();
beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterAll(() => server.close());
afterEach(() => {
  server.resetHandlers();
  vi.unstubAllEnvs();
});
beforeEach(() => {
  for (const [k, v] of Object.entries(TEST_ENV)) vi.stubEnv(k, v);
  resetEnvCache();
  resetLlmClient();
});

const body = {
  utterances: [
    { seq: 1, sourceText: '지민이 발표합니다.', translation: 'Jimin is presenting.' },
    { seq: 0, sourceText: '안녕하세요.', translation: 'Hello.' },
  ],
  glossary: [{ term: '지민', translation: 'Jimin' }],
  outputLang: 'en',
};

function request(payload: unknown) {
  return new Request('http://app.test/api/summarize', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
}

type ChatBody = {
  messages: { content: string }[];
  stream?: boolean;
  max_tokens: number;
  chat_template_kwargs: { enable_thinking: boolean };
};

/** A stream of raw deltas, ending with `finish`. */
function deltaStream(deltas: Record<string, string>[], finish = 'stop') {
  const events = [
    ...deltas.map((delta) => ({ choices: [{ index: 0, delta, finish_reason: null }] })),
    { choices: [{ index: 0, delta: {}, finish_reason: finish }] },
  ];
  return new HttpResponse(
    [...events.map((e) => JSON.stringify(e)), '[DONE]'].map((d) => `data: ${d}\n\n`).join(''),
    { headers: { 'Content-Type': 'text/event-stream' } },
  );
}

describe('POST /api/summarize', () => {
  it('streams a summary of the transcript in seq order, without the think block', async () => {
    let upstream: ChatBody | undefined;
    server.use(
      http.post(`${LLM}/chat/completions`, async ({ request }) => {
        upstream = (await request.json()) as ChatBody;
        return chatStream(['<think>\n</think>\n\n', '## Overview\n', 'Jimin presents.']);
      }),
    );
    const res = await POST(request(body));
    expect(res.status).toBe(200);
    expect(await res.text()).toBe('## Overview\nJimin presents.');
    expect(upstream?.stream).toBe(true);
    expect(upstream?.messages[1].content).toContain(
      '[0] 안녕하세요. => Hello.\n[1] 지민이 발표합니다. => Jimin is presenting.',
    );
  });

  it('summarizes a long transcript in parts, then merges them', async () => {
    const calls: ChatBody[] = [];
    server.use(
      http.post(`${LLM}/chat/completions`, async ({ request }) => {
        const b = (await request.json()) as ChatBody;
        calls.push(b);
        if (!b.stream) return chatJson(`partial ${calls.length}`);
        return chatStream(['merged']);
      }),
    );
    const long = Array.from({ length: 30 }, (_, seq) => ({
      seq,
      sourceText: '가'.repeat(1000),
      translation: 'a'.repeat(1000),
    }));
    const res = await POST(request({ ...body, utterances: long }));
    expect(await res.text()).toBe('merged');
    const parts = calls.filter((c) => !c.stream);
    expect(parts.length).toBeGreaterThan(1);
    expect(parts[0].messages[0].content).toContain(`part 1 of ${parts.length}`);
    const merge = calls.find((c) => c.stream)!;
    expect(merge.messages[1].content).toContain('### Part 1\npartial');
  });

  it('thinks only for the final merge, with room for the reasoning', async () => {
    const calls: ChatBody[] = [];
    server.use(
      http.post(`${LLM}/chat/completions`, async ({ request }) => {
        const b = (await request.json()) as ChatBody;
        calls.push(b);
        return b.stream ? chatStream(['<think>hmm</think>', 'merged']) : chatJson('partial');
      }),
    );
    const long = Array.from({ length: 30 }, (_, seq) => ({ seq, sourceText: '가'.repeat(1000) }));
    const res = await POST(
      request({ ...body, utterances: long, thinking: true, instructions: 'List deadlines.' }),
    );
    expect(await res.text()).toBe('merged');
    expect(calls.length).toBeGreaterThan(2);
    for (const c of calls) {
      expect(c.chat_template_kwargs.enable_thinking).toBe(!!c.stream);
      expect(c.messages[0].content).toContain('List deadlines.');
    }
    expect(calls.find((c) => c.stream)!.max_tokens).toBeGreaterThan(6000);
  });

  it.each([
    [
      'inline tags',
      [{ content: '<think>plan' }, { content: '</think>\n\nAnswer' }],
      'stop',
      'Answer',
    ],
    [
      'a block opened in the prompt',
      [{ content: 'plan </th' }, { content: 'ink>\nAnswer' }],
      'stop',
      'Answer',
    ],
    ['its own field', [{ reasoning_content: 'plan' }, { content: 'Answer' }], 'stop', 'Answer'],
    ['no thinking at all', [{ content: 'Ans' }, { content: 'wer' }], 'stop', 'Answer'],
    ['reasoning cut off', [{ content: 'plan, plan' }], 'length', ''],
  ])('never shows reasoning: %s', async (_name, deltas, finish, expected) => {
    server.use(
      http.post(`${LLM}/chat/completions`, () =>
        deltaStream(deltas as unknown as Record<string, string>[], finish),
      ),
    );
    const res = await POST(request({ ...body, thinking: true }));
    expect(await res.text()).toBe(expected);
  });

  it('rejects an unknown style and overlong instructions', async () => {
    expect((await POST(request({ ...body, style: 'poem' }))).status).toBe(400);
    expect((await POST(request({ ...body, instructions: 'a'.repeat(1001) }))).status).toBe(400);
  });

  it('rejects an empty transcript', async () => {
    const res = await POST(request({ ...body, utterances: [] }));
    expect(res.status).toBe(400);
    const blank = await POST(request({ ...body, utterances: [{ seq: 0, sourceText: ' ' }] }));
    expect(blank.status).toBe(400);
  });

  it('hides upstream error bodies', async () => {
    server.use(
      http.post(`${LLM}/chat/completions`, () =>
        HttpResponse.json({ error: 'secret-value leaked' }, { status: 500 }),
      ),
    );
    const res = await POST(request(body));
    expect(res.status).toBe(502);
    expect(await res.text()).not.toContain('secret-value');
  });
});
