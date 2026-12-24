/**
 * Room for any real translation of `text`, but not for a rambling answer: one runaway line would
 * hold up every line behind it.
 */
export const maxTranslationTokens = (text: string) => Math.min(400, 40 + text.length * 2);

export const firstLine = (text: string) => text.trim().split('\n', 1)[0].trim();
