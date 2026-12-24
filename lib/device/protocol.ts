import type { ChatMessage } from '@/lib/core/models';
import type { CaptionModel } from './models';

/** Languages the on-device models work in. */
export type DeviceLang = 'ko' | 'en';

/** What the caption model is told to expect. */
export type SpokenLang = DeviceLang | 'auto';

/** One hearing of a clip. */
export interface Transcript {
  lang: SpokenLang;
  text: string;
  /** Average log probability per token: closer to 0 is surer. */
  confidence: number;
}

export interface TranscribeJob {
  type: 'transcribe';
  /** 16 kHz mono. */
  audio: Float32Array;
  /** Hears the clip once per language given; the costly audio part runs only once. */
  langs: SpokenLang[];
}

export interface GenerateJob {
  type: 'generate';
  messages: ChatMessage[];
  maxTokens: number;
  /** Stop at the end of the first line. */
  oneLine?: boolean;
}

export type DeviceJob = TranscribeJob | GenerateJob;

export type DeviceRequest =
  | { type: 'load'; captions: CaptionModel }
  /** The caller sends one job at a time. */
  | { type: 'run'; id: number; job: DeviceJob }
  /** The job still answers with `done` or `error`, just sooner. */
  | { type: 'cancel'; id: number };

export type DeviceEvent =
  | { type: 'progress'; loadedBytes: number }
  | { type: 'ready' }
  | { type: 'load-error'; message: string }
  /** The next piece of generated text. */
  | { type: 'delta'; id: number; delta: string }
  | { type: 'done'; id: number; result: Transcript[] | string }
  | { type: 'error'; id: number; message: string };
