import {
  AutoModelForCausalLM,
  AutoTokenizer,
  InterruptableStoppingCriteria,
  TextStreamer,
} from '@huggingface/transformers';
import { firstLine, maxTranslationTokens } from './limits';
import { LFM } from './models';
import type { DeviceLang } from './protocol';

/**
 * Kept to one short message on purpose. With the server's longer prompt this small model sometimes
 * repeats the Korean, and as a system message it answers a cut-off line instead of translating it.
 */
const prompt = (text: string, from: DeviceLang) => {
  const [source, target] = from === 'ko' ? ['Korean', 'English'] : ['English', 'Korean'];
  return `Translate this ${source} speech into ${target}. Output only the ${target} translation, even if the text is cut off.\n\n${text}`;
};

export interface Lfm {
  translate(text: string, from: DeviceLang, onText: (text: string) => void): Promise<string>;
}

/** LFM3-1.7B, text only. */
export async function loadLfm(onBytes: (file: string, loaded: number) => void): Promise<Lfm> {
  const { repo, revision, dtype } = LFM;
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

  const thinkToken = tokenizer.encode('<think>', { add_special_tokens: false });

  return {
    async translate(text, from, onText) {
      const messages = [{ role: 'user', content: prompt(text, from) }];
      const inputs = tokenizer.apply_chat_template(messages, {
        add_generation_prompt: true,
        return_dict: true,
        enable_thinking: false,
      } as object) as object;
      let out = '';
      const stop = new InterruptableStoppingCriteria();
      const streamer = new TextStreamer(tokenizer, {
        skip_prompt: true,
        skip_special_tokens: true,
        callback_function: (part: string) => {
          out += part;
          // A line of speech is one line; what follows is notes and alternative wordings.
          if (out.trimStart().includes('\n')) stop.interrupt();
          if (out.trim()) onText(firstLine(out));
        },
      });
      await model.generate({
        ...inputs,
        do_sample: false,
        // Even with thinking off, an odd fragment can make the model think out loud.
        bad_words_ids: [thinkToken],
        max_new_tokens: maxTranslationTokens(text),
        streamer,
        stopping_criteria: stop,
      } as Parameters<typeof model.generate>[0]);
      return firstLine(out);
    },
  };
}
