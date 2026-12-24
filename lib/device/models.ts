/** The on-device models, pinned to exact revisions so a change upstream can't change results. */

const HUB = 'https://huggingface.co';

/** Browser cache that holds every model file, so deleting it frees all of them. */
export const MODEL_CACHE = 'nunchi-models';

/** Where scripts/copy-device-assets.mjs puts onnxruntime-web. */
export const ORT_PATH = '/ort/';

// The decoder repo's own encoder is 8-bit and 415 MB. This 4-bit one was as accurate on our clips.
const NANO_ENCODER = {
  repo: 'kaptionai/cohere-transcribe-2-nano-web',
  revision: '263517a604acb1ff7f080f421204b6143504fbe6',
  file: 'q4/encoder.onnx',
};
const NANO_DECODER = {
  repo: 'danyalmalik/Cohere-Transcribe-2-Nano-ONNX-WebGPU',
  revision: '42705b9fbaa9a4084e9117528d657d5626a42f3f',
  file: 'decoder.onnx',
};

const fileUrl = (f: { repo: string; revision: string; file: string }) =>
  `${HUB}/${f.repo}/resolve/${f.revision}/${f.file}`;

export const NANO = {
  encoderUrl: fileUrl(NANO_ENCODER),
  decoderUrl: fileUrl(NANO_DECODER),
  tokenizer: { repo: NANO_DECODER.repo, revision: NANO_DECODER.revision },
};

export const LFM = {
  repo: 'onnx-community/LFM3-1.7B-ONNX',
  revision: '65693412fd6c53fe9bddcebf5e0a99fa08f2a870',
  dtype: 'q4f16',
} as const;

/** About 233 MB + 58 MB for captions and 1,087 MB for text. */
export const DOWNLOAD_BYTES = 1_378_000_000;
