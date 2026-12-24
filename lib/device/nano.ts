import { AutoTokenizer, CohereAsrFeatureExtractor } from '@huggingface/transformers';
import * as ort from 'onnxruntime-web-device/webgpu';
import { MODEL_CACHE, NANO } from './models';
import { lastArgmax, NANO_END, nanoPrompt } from './nano-prompt';
import type { DeviceLang } from './protocol';

/** The model accepts 512 positions; a 25 s line needs around 100. */
const MAX_TOKENS = 448;
/** Decoder cache shape: 4 key/value heads of 128. */
const EMPTY_CACHE = [1, 4, 0, 128];

/** Same audio front end as the model's processor_config.json, without the random dither. */
const FEATURES = {
  feature_size: 128,
  sampling_rate: 16_000,
  n_fft: 512,
  win_length: 400,
  hop_length: 160,
  preemphasis: 0.97,
  padding_value: 0,
  dither: 0,
  max_audio_clip_s: 35,
  overlap_chunk_second: 5,
  padding_side: 'right',
  return_attention_mask: true,
};

/** Fetches a model file once; later loads read it from the browser's cache. */
async function modelFile(url: string, onBytes: (loaded: number) => void): Promise<Uint8Array> {
  const cache = await caches.open(MODEL_CACHE);
  const saved = await cache.match(url);
  if (saved) {
    const bytes = new Uint8Array(await saved.arrayBuffer());
    onBytes(bytes.length);
    return bytes;
  }
  const res = await fetch(url);
  if (!res.ok || !res.body) throw new Error(`Couldn't download the speech model (${res.status}).`);
  let loaded = 0;
  const counted = res.body.pipeThrough(
    new TransformStream<Uint8Array<ArrayBuffer>, Uint8Array<ArrayBuffer>>({
      transform(chunk, controller) {
        loaded += chunk.length;
        onBytes(loaded);
        controller.enqueue(chunk);
      },
    }),
  );
  const bytes = new Uint8Array(await new Response(counted).arrayBuffer());
  await cache.put(url, new Response(bytes, { headers: { 'content-length': `${bytes.length}` } }));
  return bytes;
}

export interface Nano {
  transcribe(
    audio: Float32Array,
    lang: DeviceLang,
    onText: (text: string) => void,
  ): Promise<string>;
}

/** Cohere Transcribe 2 Nano: an encoder run once per line, then a decoder run once per token. */
export async function loadNano(onBytes: (file: string, loaded: number) => void): Promise<Nano> {
  const [tokenizer, encoderBytes, decoderBytes] = await Promise.all([
    AutoTokenizer.from_pretrained(NANO.tokenizer.repo, { revision: NANO.tokenizer.revision }),
    modelFile(NANO.encoderUrl, (n) => onBytes(NANO.encoderUrl, n)),
    modelFile(NANO.decoderUrl, (n) => onBytes(NANO.decoderUrl, n)),
  ]);
  const features = new CohereAsrFeatureExtractor(FEATURES);
  // Everything but the scores stays on the GPU between steps; copying it back is what's slow.
  const encoder = await ort.InferenceSession.create(encoderBytes, {
    executionProviders: ['webgpu'],
    preferredOutputLocation: 'gpu-buffer',
  });
  const layers = encoder.outputNames.filter((n) => n.startsWith('cross_key.')).length;
  const kept = Array.from({ length: layers }, (_, i) => [`present_key.${i}`, `present_value.${i}`]);
  const decoder = await ort.InferenceSession.create(decoderBytes, {
    executionProviders: ['webgpu'],
    preferredOutputLocation: {
      logits: 'cpu',
      ...Object.fromEntries(kept.flat().map((name) => [name, 'gpu-buffer' as const])),
    },
  });
  const pastNames = decoder.inputNames.filter((n) => n.startsWith('past_'));

  return {
    async transcribe(audio, lang, onText) {
      const { input_features } = await features._call(audio);
      const encoded = await encoder.run({
        input_features: new ort.Tensor(
          'float32',
          input_features.data as Float32Array,
          input_features.dims,
        ),
      });
      let past: Record<string, ort.Tensor> = Object.fromEntries(
        pastNames.map((n) => [n, new ort.Tensor('float32', new Float32Array(0), EMPTY_CACHE)]),
      );
      const free = (tensors: Record<string, ort.Tensor>) =>
        Object.values(tensors).forEach((t) => t.dispose());

      try {
        let feed = nanoPrompt(lang);
        const tokens: number[] = [];
        let text = '';
        while (tokens.length < MAX_TOKENS) {
          const { logits, ...present } = await decoder.run({
            input_ids: new ort.Tensor('int64', BigInt64Array.from(feed, BigInt), [1, feed.length]),
            ...encoded,
            ...past,
          });
          free(past);
          past = Object.fromEntries(
            Object.entries(present).map(([n, t]) => [n.replace('present_', 'past_'), t]),
          );
          const next = lastArgmax(logits.data as Float32Array, logits.dims[2]);
          if (next === NANO_END) break;
          tokens.push(next);
          feed = [next];
          text = tokenizer.decode(tokens, { skip_special_tokens: true }).trim();
          if (text) onText(text);
        }
        return text;
      } finally {
        free(past);
        free(encoded);
      }
    },
  };
}
