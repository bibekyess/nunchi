'use client';

import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { SUPPORTED_LANGS, type Lang } from '@/lib/languages';
import { MAX_LINE_CHARS } from '@/lib/pipeline/queue';
import { Button, Textarea } from '../ui';

/**
 * Corrects what was heard in one line. Enter saves and Esc cancels, except while an input method
 * is still composing (Korean): there those keys belong to it.
 */
export function LineEditor({
  text,
  lang,
  translation,
  onSave,
  onClose,
}: {
  text: string;
  lang?: Lang;
  translation?: string;
  onSave: (text: string) => void;
  onClose: () => void;
}) {
  // What the line said when editing began. Saving it unchanged must not undo a change made to
  // the line meanwhile.
  const [original] = useState(text);
  const [value, setValue] = useState(text);
  const form = useRef<HTMLFormElement>(null);
  const field = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    const el = field.current;
    el?.focus({ preventScroll: true });
    el?.setSelectionRange(el.value.length, el.value.length);
    form.current?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }, []);

  const save = () => {
    if (!value.trim()) return;
    if (value !== original) onSave(value);
    onClose();
  };

  const onKeyDown = (e: KeyboardEvent) => {
    // Safari ends the composition before this event; only keyCode 229 gives it away.
    if (e.nativeEvent.isComposing || e.keyCode === 229) return;
    if (e.key === 'Escape') onClose();
    else if (e.key === 'Enter' && e.target === field.current) save();
    else return;
    e.preventDefault();
  };

  return (
    <form
      ref={form}
      data-editing
      className="rounded-2xl bg-lavender px-3 py-3"
      onSubmit={(e) => {
        e.preventDefault();
        save();
      }}
      onKeyDown={onKeyDown}
    >
      <Textarea
        ref={field}
        lang={lang}
        rows={2}
        maxLength={MAX_LINE_CHARS}
        value={value}
        onChange={(e) => setValue(e.target.value)}
        aria-label={lang ? `What was said (${SUPPORTED_LANGS[lang].name})` : 'What was said'}
        enterKeyHint="done"
        className="field-sizing-content min-h-0!"
      />
      {translation && <p className="mt-2 px-1 text-sm text-ink-muted">{translation}</p>}
      <div className="mt-2 flex justify-end gap-2">
        <Button size="sm" variant="ghost" onClick={onClose}>
          Cancel
        </Button>
        <Button size="sm" variant="primary" type="submit" disabled={!value.trim()}>
          Save
        </Button>
      </div>
    </form>
  );
}
