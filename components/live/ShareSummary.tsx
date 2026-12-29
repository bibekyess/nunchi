'use client';

import { Check, Radio } from 'lucide-react';
import { MAX_SUMMARY_CHARS } from '@/lib/live/contract';
import { selectIsLive, useLiveStore } from '@/lib/live/host';
import { useSessionStore } from '@/lib/session/store';
import { Button } from '../ui';

/** While live: shares the current summary with viewers. They never get one without this tap. */
export function ShareSummary() {
  const live = useLiveStore(selectIsLive);
  const publisher = useLiveStore((s) => s.publisher);
  const shared = useLiveStore((s) => s.summary);
  const sent = useLiveStore((s) => s.sentSummary);
  const elsewhere = useLiveStore((s) => s.phase === 'elsewhere');
  const summary = useSessionStore((s) => s.session?.summary);
  if (!live || !summary) return null;

  const text = summary.slice(0, MAX_SUMMARY_CHARS);
  const asked = shared === text;
  const current = sent === text;
  return (
    <div className="flex min-h-11 animate-fade-in items-center gap-3 rounded-2xl bg-lavender px-4 py-1.5 text-sm text-accent-ink">
      {current && !elsewhere ? (
        <Check className="h-4 w-4 shrink-0" aria-hidden />
      ) : (
        <Radio className="h-4 w-4 shrink-0" aria-hidden />
      )}
      <p className="min-w-0 flex-1" role="status">
        {elsewhere
          ? 'Live from another tab. Share the summary from there.'
          : current
            ? 'Viewers can see this summary.'
            : asked
              ? 'Sharing with viewers…'
              : shared === undefined
                ? "Viewers can't see the summary yet."
                : 'Viewers still see an earlier summary.'}
      </p>
      {!current && !asked && !elsewhere && (
        <Button size="sm" onClick={() => publisher?.shareSummary(summary)}>
          Share summary
        </Button>
      )}
    </div>
  );
}
