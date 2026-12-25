/** The on-device models, pinned to exact revisions so a change upstream can't change results. */

const HUB = 'https://huggingface.co';

/** Browser cache that holds every model file, so deleting it frees all of them. */
export const MODEL_CACHE = 'nunchi-models';

/** Where scripts/copy-device-assets.mjs puts onnxruntime-web. */
export const ORT_PATH = '/ort/';

const fileUrl = (repo: string, revision: string, file: string) =>
  `${HUB}/${repo}/resolve/${revision}/${file}`;

export type CaptionModel = 'nano' | 'full';

export interface CaptionFiles {
  encoderUrl: string;
  /** Weights stored beside the encoder, and the name the encoder looks them up by. */
  encoderData?: { url: string; path: string };
  decoderUrl: string;
  tokenizer: { repo: string; revision: string };
  bytes: number;
}

const NANO = {
  repo: 'danyalmalik/Cohere-Transcribe-2-Nano-ONNX-WebGPU',
  revision: '42705b9fbaa9a4084e9117528d657d5626a42f3f',
};
const FULL = {
  repo: 'danyalmalik/Cohere-Transcribe-2-ONNX-WebGPU',
  revision: '7a19d44abc48dff23bbb90e75f784c6ca5c517ab',
};

/** Cohere Transcribe 2 in its two sizes. Same prompt, audio input and tokens. */
export const CAPTION_MODELS: Record<CaptionModel, CaptionFiles> = {
  nano: {
    // NANO's own encoder is 8-bit and 415 MB. This 4-bit one was as accurate on our clips.
    encoderUrl: fileUrl(
      'kaptionai/cohere-transcribe-2-nano-web',
      '263517a604acb1ff7f080f421204b6143504fbe6',
      'q4/encoder.onnx',
    ),
    decoderUrl: fileUrl(NANO.repo, NANO.revision, 'decoder.onnx'),
    tokenizer: NANO,
    bytes: 291_000_000,
  },
  full: {
    encoderUrl: fileUrl(FULL.repo, FULL.revision, 'encoder.onnx'),
    encoderData: {
      url: fileUrl(FULL.repo, FULL.revision, 'encoder.onnx.data'),
      path: 'encoder.onnx.data',
    },
    decoderUrl: fileUrl(FULL.repo, FULL.revision, 'decoder.onnx'),
    tokenizer: FULL,
    bytes: 1_466_000_000,
  },
};

/** Tencent Hy-MT3 1.8B, Apache-2.0. */
export const TRANSLATOR = {
  repo: 'ryusei-46/Hy-MT3-1.8B-ONNX-WebGPU',
  revision: 'b97425f29665d138b0d27023c7f62644979cc680',
  dtype: 'q4f16',
} as const;

const TRANSLATOR_BYTES = 1_085_000_000;

/** Everything one choice of caption model needs, translation included. */
export const downloadBytes = (captions: CaptionModel) =>
  CAPTION_MODELS[captions].bytes + TRANSLATOR_BYTES;

/** The large files of one choice of caption model: with these saved, loading needs no download. */
export function modelUrls(captions: CaptionModel): string[] {
  const { encoderUrl, encoderData, decoderUrl } = CAPTION_MODELS[captions];
  const translator = fileUrl(
    TRANSLATOR.repo,
    TRANSLATOR.revision,
    `onnx/model_${TRANSLATOR.dtype}.onnx`,
  );
  return [
    encoderUrl,
    ...(encoderData ? [encoderData.url] : []),
    decoderUrl,
    translator,
    `${translator}_data`,
  ];
}

/** Whether a saved file belongs to a model or version we no longer use. */
export const isOutdated = (url: string) =>
  ![
    TRANSLATOR.revision,
    ...Object.values(CAPTION_MODELS).flatMap((m) => [m.encoderUrl, m.tokenizer.revision]),
  ].some((current) => url.includes(current));
