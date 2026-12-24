'use client';

import { X } from 'lucide-react';
import type { ReactNode } from 'react';
import { cx, IconButton } from '../ui';

type BannerTone = 'neutral' | 'accent' | 'warn' | 'danger';

// Tints are layered over a solid surface: the soft tones are translucent in dark mode, and
// transcript text scrolling under the glass bar must not show through.
const TONES: Record<BannerTone, string> = {
  neutral: 'border-line text-ink [--tint:transparent]',
  accent: 'border-transparent text-accent-ink [--tint:var(--lavender)]',
  warn: 'border-transparent text-warn-ink [--tint:var(--warn-soft)]',
  danger: 'border-transparent text-danger-ink [--tint:var(--danger-soft)]',
};

/** A tinted notice under the toolbar (inside the glass top bar, so no blur of its own). */
export function Banner({
  tone,
  icon,
  children,
  onDismiss,
  role = 'alert',
}: {
  tone: BannerTone;
  icon: ReactNode;
  children: ReactNode;
  onDismiss?: () => void;
  /** `note` for text that keeps changing, so screen readers don't read out every change. */
  role?: 'alert' | 'note';
}) {
  return (
    <div
      className={cx(
        'mb-2 flex animate-slide-down-in items-center gap-3 rounded-2xl border bg-surface bg-[image:linear-gradient(var(--tint),var(--tint))] py-1.5 pl-4 text-sm shadow-sm',
        onDismiss ? 'pr-1' : 'pr-2',
        TONES[tone],
      )}
      role={role}
    >
      <span className="flex shrink-0 [&>svg]:h-4 [&>svg]:w-4" aria-hidden>
        {icon}
      </span>
      <div className="flex min-h-11 flex-1 flex-wrap items-center gap-x-3 gap-y-1">{children}</div>
      {onDismiss && (
        <IconButton
          label="Dismiss"
          variant="ghost"
          onClick={onDismiss}
          className="enabled:text-current"
        >
          <X className="h-4 w-4" aria-hidden />
        </IconButton>
      )}
    </div>
  );
}
