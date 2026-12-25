'use client';

import { Radio } from 'lucide-react';
import { useState } from 'react';
import { selectIsLive, useLiveStore } from '@/lib/live/host';
import { Button, cx } from '../ui';
import { LiveDialog } from './LiveDialog';

/** Opens the Go live dialog; while live it is lit and shows how many people are watching. */
export function GoLiveButton({ className }: { className?: string }) {
  const [open, setOpen] = useState(false);
  const live = useLiveStore(selectIsLive);
  const connected = useLiveStore((s) => s.phase === 'live');
  const viewers = useLiveStore((s) => s.viewers);
  const label = live ? `Live, ${viewers} watching. Sharing options` : 'Go live';

  return (
    <>
      {/* The wrapper hides it at some widths; Button's own display class would override `hidden`. */}
      <span className={cx('shrink-0', className)}>
        <Button
          aria-label={label}
          title={label}
          variant={live ? 'accent' : 'secondary'}
          onClick={() => setOpen(true)}
          className="gap-1.5! px-3.5!"
        >
          <Radio className={cx('h-4.5 w-4.5', live && !connected && 'opacity-50')} aria-hidden />
          {/* Icon only where the row has no room (phones under 384 px). */}
          <span className="tabular-nums max-[24rem]:hidden">
            {live ? (viewers > 0 ? `Live · ${viewers}` : 'Live') : 'Go live'}
          </span>
        </Button>
      </span>
      {/* Outside the wrapper: hidden by a resize or rotation, an open dialog would block the page. */}
      {open && <LiveDialog onClose={() => setOpen(false)} />}
    </>
  );
}
