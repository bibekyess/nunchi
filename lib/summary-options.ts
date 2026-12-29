// How a summary should be written: a style, the reader's own instructions, and whether the
// model may think first. Kept with the session; the last choice pre-fills new ones.
import { readJson, writeJson } from '@/lib/browser/storage';

export const SUMMARY_STYLES = ['standard', 'brief', 'actions', 'detailed'] as const;
export type SummaryStyle = (typeof SUMMARY_STYLES)[number];

export const SUMMARY_INSTRUCTIONS_MAX = 1000;

export interface SummaryOptions {
  style: SummaryStyle;
  /** The reader's own words, e.g. "Focus on the launch date". */
  instructions?: string;
  /** Think before writing: better, but slower. Only the app's own server does this. */
  thinking: boolean;
}

export const DEFAULT_SUMMARY_OPTIONS: SummaryOptions = { style: 'standard', thinking: false };

const LAST_OPTIONS_KEY = 'nunchi.lastSummaryOptions';

/** Turns anything (missing, old or hand-edited data) into valid options. */
export function sanitizeSummaryOptions(raw: unknown): SummaryOptions {
  const o = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const instructions =
    typeof o.instructions === 'string'
      ? o.instructions.trim().slice(0, SUMMARY_INSTRUCTIONS_MAX)
      : '';
  return {
    style: SUMMARY_STYLES.find((s) => s === o.style) ?? DEFAULT_SUMMARY_OPTIONS.style,
    ...(instructions && { instructions }),
    thinking: o.thinking === true,
  };
}

export const loadLastSummaryOptions = () => readJson(LAST_OPTIONS_KEY, sanitizeSummaryOptions);

export const saveLastSummaryOptions = (options: SummaryOptions) =>
  writeJson(LAST_OPTIONS_KEY, options);
