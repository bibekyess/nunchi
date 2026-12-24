import { AutoTokenizer, CohereAsrFeatureExtractor } from '@huggingface/transformers';
import * as ort from 'onnxruntime-web-device/webgpu';
import { COHERE_END, coherePrompt, topToken } from './cohere-prompt';
import { CAPTION_MODELS, MODEL_CACHE, type CaptionModel } from './models';
import type { SpokenLang, TranscribeJob, Transcript } from './protocol';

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
  const headers = { 'content-length': `${bytes.length}` };
  await cache.put(url, new Response(bytes, { headers })).catch(() => {
    // Chrome stops saving when only about 4 GB of disk is left, whatever quota it reports.
    throw new Error("Couldn't save the models. The disk is probably almost full.");
  });
  return bytes;
}

export interface SpeechToText {
  /** One transcript per language asked for, in that order. */
  transcribe(job: TranscribeJob, signal?: AbortSignal): Promise<Transcript[]>;
}

const free = (tensors: Record<string, ort.Tensor>) =>
  Object.values(tensors).forEach((t) => t.dispose());

/** Cohere Transcribe 2: an encoder run once per line, then a decoder run once per token. */
export async function loadCohere(
  model: CaptionModel,
  onBytes: (file: string, loaded: number) => void,
): Promise<SpeechToText> {
  const files = CAPTION_MODELS[model];
  const get = (url: string) => modelFile(url, (n) => onBytes(url, n));
  const { encoderData } = files;
  const [tokenizer, encoderBytes, externalData, decoderBytes] = await Promise.all([
    AutoTokenizer.from_pretrained(files.tokenizer.repo, { revision: files.tokenizer.revision }),
    get(files.encoderUrl),
    encoderData && get(encoderData.url).then((data) => [{ path: encoderData.path, data }]),
    get(files.decoderUrl),
  ]);
  const features = new CohereAsrFeatureExtractor(FEATURES);
  // Everything but the scores stays on the GPU between steps; copying it back is what's slow.
  const encoder = await ort.InferenceSession.create(encoderBytes, {
    executionProviders: ['webgpu'],
    preferredOutputLocation: 'gpu-buffer',
    ...(externalData && { externalData }),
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

  async function decode(
    encoded: Record<string, ort.Tensor>,
    lang: SpokenLang,
    signal?: AbortSignal,
  ): Promise<Transcript> {
    let past: Record<string, ort.Tensor> = Object.fromEntries(
      pastNames.map((n) => [n, new ort.Tensor('float32', new Float32Array(0), EMPTY_CACHE)]),
    );
    let feed = coherePrompt(lang);
    const tokens: number[] = [];
    let logProbs = 0;
    let steps = 0;
    try {
      while (tokens.length < MAX_TOKENS && !signal?.aborted) {
        const { logits, ...present } = await decoder.run({
          input_ids: new ort.Tensor('int64', BigInt64Array.from(feed, BigInt), [1, feed.length]),
          ...encoded,
          ...past,
        });
        free(past);
        past = Object.fromEntries(
          Object.entries(present).map(([n, t]) => [n.replace('present_', 'past_'), t]),
        );
        const { token, logProb } = topToken(logits.data as Float32Array, logits.dims[2]);
        logProbs += logProb;
        steps++;
        if (token === COHERE_END) break;
        tokens.push(token);
        feed = [token];
      }
    } finally {
      free(past);
    }
    const text = tokenizer.decode(tokens, { skip_special_tokens: true }).trim();
    return { lang, text, confidence: steps ? logProbs / steps : 0 };
  }

  return {
    async transcribe({ audio, langs }, signal) {
      const { input_features } = await features._call(audio);
      const encoded = await encoder.run({
        input_features: new ort.Tensor(
          'float32',
          input_features.data as Float32Array,
          input_features.dims,
        ),
      });
      try {
        const heard: Transcript[] = [];
        for (const lang of langs) heard.push(await decode(encoded, lang, signal));
        return heard;
      } finally {
        free(encoded);
      }
    },
  };
}
