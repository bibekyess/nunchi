import {
  AutoModelForCausalLM,
  AutoTokenizer,
  InterruptableStoppingCriteria,
  TextStreamer,
} from '@huggingface/transformers';
import { firstLine, maxTranslationTokens } from './limits';
import { digitsForKoreanNumbers } from './korean-numbers';
import { TRANSLATOR } from './models';
import type { DeviceLang } from './protocol';
import { checkWeekdays } from './weekdays';

const ONLY =
  'Note that you should only output the translated result without any additional explanation:';

/** The wording from the model's own card. Without "polite", it often answers in casual Korean. */
const PROMPT: Record<DeviceLang, string> = {
  ko: `Translate the following text into English. ${ONLY}`,
  en: `Translate the following text into Korean, using polite business Korean (합니다체). ${ONLY}`,
};

export interface Translator {
  /** `unsure`: a day of the week may be wrong. */
  translate(
    text: string,
    from: DeviceLang,
    onText: (text: string) => void,
  ): Promise<{ text: string; unsure: boolean }>;
}

/** Hy-MT3 1.8B, a translation-only model. */
export async function loadTranslator(
  onBytes: (file: string, loaded: number) => void,
): Promise<Translator> {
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
    async translate(text, from, onText) {
      const source = from === 'ko' ? digitsForKoreanNumbers(text) : text;
      const messages = [{ role: 'user', content: `${PROMPT[from]}\n\n${source}` }];
      const inputs = tokenizer.apply_chat_template(messages, {
        add_generation_prompt: true,
        return_dict: true,
      }) as object;
      let out = '';
      const stop = new InterruptableStoppingCriteria();
      const streamer = new TextStreamer(tokenizer, {
        skip_prompt: true,
        skip_special_tokens: true,
        callback_function: (part: string) => {
          out += part;
          // A line of speech is one line; anything after it would be notes.
          if (out.trimStart().includes('\n')) stop.interrupt();
          if (out.trim()) onText(firstLine(out));
        },
      });
      await model.generate({
        ...inputs,
        do_sample: false,
        max_new_tokens: maxTranslationTokens(text),
        streamer,
        stopping_criteria: stop,
      } as Parameters<typeof model.generate>[0]);
      return checkWeekdays(text, firstLine(out), from);
    },
  };
}
