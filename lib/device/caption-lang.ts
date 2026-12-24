import type { DeviceLang } from './protocol';

/**
 * The language a caption is in, read off the text: the model detects it but doesn't say which.
 * Korean speech often has English words in it, so it counts as Korean unless those outnumber it.
 */
export function captionLang(text: string): DeviceLang {
  const hangul = text.match(/[가-힣]/g)?.length ?? 0;
  const latinWords = text.match(/[a-z][a-z'’-]*/gi)?.length ?? 0;
  return latinWords > hangul ? 'en' : 'ko';
}
