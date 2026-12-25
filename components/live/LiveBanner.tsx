'use client';

import { KeyRound, Radio, ShieldAlert } from 'lucide-react';
import { useEffect, useState } from 'react';
import { useLiveStore } from '@/lib/live/host';
import { PasscodeForm } from '../PasscodeForm';
import { Banner } from '../session/Banner';
import { Button } from '../ui';

/** A short drop fixes itself; only a longer one is worth a notice. */
const PATIENCE_MS = 6_000;

/** What the host must know about sharing without opening the dialog. */
export function LiveBanner() {
  const phase = useLiveStore((s) => s.phase);
  const publisher = useLiveStore((s) => s.publisher);
  const over = useLiveStore((s) => s.notice === 'over');
  const waiting = phase === 'reconnecting' || phase === 'stopping';
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    if (!waiting) return;
    const t = setTimeout(() => setSlow(true), PATIENCE_MS);
    return () => {
      clearTimeout(t);
      setSlow(false);
    };
  }, [waiting]);

  if (phase === 'confirm') {
    return (
      <Banner tone="warn" icon={<ShieldAlert />}>
        <span>
          Viewers get no new lines: this session uses On-device, and sharing sends its text through
          the server.
        </span>
        <Button size="sm" onClick={() => publisher?.confirmDevice()}>
          Send text and continue
        </Button>
        <Button size="sm" variant="ghost" onClick={() => publisher?.stop()}>
          Stop sharing
        </Button>
      </Banner>
    );
  }
  if (phase === 'passcode') {
    return (
      <Banner tone="accent" icon={<KeyRound />}>
        <PasscodeForm
          id="live-banner-passcode"
          label="Passcode needed to keep sharing"
          inline
          className="flex-1 py-1"
        />
      </Banner>
    );
  }
  if (phase === 'off' && over) {
    return (
      <Banner tone="warn" icon={<Radio />}>
        <span>Live sharing has ended and the link is closed. Tap Go live to share a new link.</span>
        <Button size="sm" variant="ghost" onClick={() => publisher?.dismissNotice()}>
          Dismiss
        </Button>
      </Banner>
    );
  }
  if (!waiting || !slow) return null;
  return (
    <Banner tone="warn" icon={<Radio />}>
      <span>
        {phase === 'stopping'
          ? "The link isn't closed yet: the server can't be reached. Retrying."
          : 'Viewers are behind: the live server can’t be reached. Recording continues, and they catch up when it returns.'}
      </span>
    </Banner>
  );
}
