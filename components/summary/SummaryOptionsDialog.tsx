'use client';

import { useState } from 'react';
import { useEngineChoice } from '@/lib/settings/use-engine-settings';
import {
  sanitizeSummaryOptions,
  SUMMARY_INSTRUCTIONS_MAX,
  SUMMARY_STYLES,
  type SummaryOptions,
  type SummaryStyle,
} from '@/lib/summary-options';
import { Button, cx, Dialog, Switch, Textarea } from '../ui';

export const STYLE_INFO: Record<SummaryStyle, { label: string; description: string }> = {
  standard: { label: 'Standard', description: 'Overview and key points' },
  brief: { label: 'Brief', description: 'Just a few bullets' },
  actions: { label: 'Action items', description: 'Tasks and decisions' },
  detailed: { label: 'Detailed minutes', description: 'Topic by topic' },
};

export function SummaryOptionsDialog({
  open,
  onClose,
  options,
  onSave,
}: {
  open: boolean;
  onClose: () => void;
  options: SummaryOptions;
  onSave: (options: SummaryOptions) => void;
}) {
  // Mounted fresh each time it opens (see caller), so the draft starts from what's in use.
  const [draft, setDraft] = useState(options);
  const canThink = useEngineChoice().summary === 'server';

  const save = () => {
    onSave(sanitizeSummaryOptions(draft));
    onClose();
  };

  return (
    <Dialog
      open={open}
      onClose={onClose}
      title="Summary options"
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" onClick={save}>
            Save
          </Button>
        </>
      }
    >
      <fieldset>
        <legend className="text-sm font-medium">Style</legend>
        <div className="mt-1.5 grid grid-cols-2 gap-2">
          {SUMMARY_STYLES.map((style) => (
            <label
              key={style}
              className={cx(
                'relative cursor-pointer rounded-2xl border px-3.5 py-3 transition-[background-color,border-color] duration-150 ease-out has-[input:focus-visible]:outline-2 has-[input:focus-visible]:outline-offset-2 has-[input:focus-visible]:outline-ring',
                draft.style === style
                  ? 'border-accent bg-lavender text-accent-ink'
                  : 'border-line bg-surface hover:border-line-strong',
              )}
            >
              <input
                type="radio"
                name="summary-style"
                className="sr-only"
                aria-label={STYLE_INFO[style].label}
                checked={draft.style === style}
                onChange={() => setDraft((d) => ({ ...d, style }))}
              />
              <span className="block text-sm font-medium">{STYLE_INFO[style].label}</span>
              <span
                className={cx('block text-[0.8125rem]', draft.style !== style && 'text-ink-muted')}
              >
                {STYLE_INFO[style].description}
              </span>
            </label>
          ))}
        </div>
      </fieldset>

      <label className="mt-6 block text-sm font-medium" htmlFor="summary-instructions">
        Instructions <span className="font-normal text-ink-muted">(optional)</span>
      </label>
      <Textarea
        id="summary-instructions"
        value={draft.instructions ?? ''}
        onChange={(e) => setDraft((d) => ({ ...d, instructions: e.target.value }))}
        rows={3}
        maxLength={SUMMARY_INSTRUCTIONS_MAX}
        placeholder="e.g. Focus on what affects the design team, and list every deadline"
        className="mt-1.5"
      />

      <Switch
        className="mt-5"
        label="Higher quality"
        description={
          canThink
            ? 'Thinks before writing. Can take a few minutes.'
            : 'Only available when the summary runs on Server.'
        }
        checked={canThink && draft.thinking}
        disabled={!canThink}
        onChange={(thinking) => setDraft((d) => ({ ...d, thinking }))}
      />
    </Dialog>
  );
}
