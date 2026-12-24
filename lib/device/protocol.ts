import type { CaptionModel } from './models';

/** Languages the on-device models translate between. */
export type DeviceLang = 'ko' | 'en';

/** What the caption model is told to expect. */
export type SpokenLang = DeviceLang | 'auto';

export type DeviceRequest =
  | { type: 'load'; captions: CaptionModel }
  /** One finished line of speech, 16 kHz mono. Lines run one at a time, in order. */
  | { type: 'line'; id: number; audio: Float32Array; lang: SpokenLang };

export type DeviceEvent =
  | { type: 'progress'; loadedBytes: number }
  | { type: 'ready'; loadMs: number }
  | { type: 'load-error'; message: string }
  /** The line left the queue. */
  | { type: 'start'; id: number }
  /** `text` is everything so far, not the new part. */
  | { type: 'caption'; id: number; text: string; done: boolean }
  | { type: 'translation'; id: number; text: string; done: boolean; unsure?: boolean }
  | { type: 'line-error'; id: number; message: string };
