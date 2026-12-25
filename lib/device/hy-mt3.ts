import {
  AutoModelForCausalLM,
  AutoTokenizer,
  InterruptableStoppingCriteria,
  TextStreamer,
} from '@huggingface/transformers';
import { TRANSLATOR } from './models';
import type { GenerateJob } from './protocol';

export interface TextModel {
  generate(
    job: GenerateJob,
    onDelta: (delta: string) => void,
    signal?: AbortSignal,
  ): Promise<string>;
}

/** Hy-MT3 1.8B, a small translation model. */
export async function loadHyMt3(
  onBytes: (file: string, loaded: number) => void,
): Promise<TextModel> {
  const { repo, revision, dtype } = TRANSLATOR;
  const [tokenizer, model] = await Promise.all([
    AutoTokenizer.from_pretrained(repo, { revision }),
    AutoModelForCausalLM.from_pretrained(repo, {
      revision,
      dtype,
      device: 'webgpu',
      progress_callback: (p) => {
        if (p.status === 'progress') onBytes(p.file, p.loaded);
      },
    }),
  ]);

  return {
    async generate({ messages, maxTokens, oneLine }, onDelta, signal) {
      const inputs = tokenizer.apply_chat_template(messages, {
        add_generation_prompt: true,
        return_dict: true,
      }) as object;
      const stop = new InterruptableStoppingCriteria();
      const onAbort = () => stop.interrupt();
      signal?.addEventListener('abort', onAbort, { once: true });
      let out = '';
      const streamer = new TextStreamer(tokenizer, {
        skip_prompt: true,
        skip_special_tokens: true,
        callback_function: (piece: string) => {
          if (stop.interrupted) return;
          let delta = out ? piece : piece.trimStart();
          const end = oneLine ? delta.indexOf('\n') : -1;
          if (end >= 0) {
            delta = delta.slice(0, end);
            stop.interrupt();
          }
          out += delta;
          if (delta) onDelta(delta);
        },
      });
      try {
        await model.generate({
          ...inputs,
          do_sample: false,
          max_new_tokens: maxTokens,
          streamer,
          stopping_criteria: stop,
        } as Parameters<typeof model.generate>[0]);
      } finally {
        signal?.removeEventListener('abort', onAbort);
      }
      return out.trim();
    },
  };
}
