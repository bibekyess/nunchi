'use client';

import { Check, Copy, Loader2, Radio, Share2, TriangleAlert } from 'lucide-react';
import { useEffect, useState, type ReactNode } from 'react';
import { livePagePath, READABLE_MS } from '@/lib/live/contract';
import { needsDeviceConsent, selectIsLive, useLiveStore } from '@/lib/live/host';
import { PasscodeForm } from '../PasscodeForm';
import { Badge, Button, Dialog, Input } from '../ui';
import { QrCode } from './QrCode';

const clock = (ms: number) =>
  new Date(ms).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });

function Notice({ tone, children }: { tone: 'warn' | 'danger'; children: ReactNode }) {
  return (
    <div
      role="alert"
      className={
        tone === 'warn'
          ? 'flex items-start gap-3 rounded-2xl bg-warn-soft px-4 py-3 text-sm text-warn-ink'
          : 'flex items-start gap-3 rounded-2xl bg-danger-soft px-4 py-3 text-sm text-danger-ink'
      }
    >
      <TriangleAlert className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
      <div className="min-w-0 flex-1">{children}</div>
    </div>
  );
}

const DEVICE_WARNING =
  'Some or all of this session was processed on your device. Going live sends the transcript through the nunchi server to everyone with the link.';

export function LiveDialog({ onClose }: { onClose: () => void }) {
  const live = useLiveStore(selectIsLive);
  const stopping = useLiveStore((s) => s.phase === 'stopping');
  if (stopping) return <StoppingDialog onClose={onClose} />;
  return live ? <SharingDialog onClose={onClose} /> : <StartDialog onClose={onClose} />;
}

function StartDialog({ onClose }: { onClose: () => void }) {
  const publisher = useLiveStore((s) => s.publisher);
  const starting = useLiveStore((s) => s.phase === 'starting');
  const notice = useLiveStore((s) => s.notice);
  const [askDevice, setAskDevice] = useState(false);

  const start = () => {
    if (needsDeviceConsent() && !askDevice) setAskDevice(true);
    else void publisher?.goLive({ deviceOk: askDevice });
  };

  return (
    <Dialog
      open
      onClose={onClose}
      size="sm"
      title={askDevice ? 'Send text through the server?' : 'Go live'}
      footer={
        <>
          <Button variant="ghost" onClick={askDevice ? () => setAskDevice(false) : onClose}>
            {askDevice ? 'Back' : 'Cancel'}
          </Button>
          <Button variant="primary" onClick={start} disabled={starting || !publisher}>
            {starting ? (
              <Loader2 className="h-4 w-4 animate-spin" aria-hidden />
            ) : (
              <Radio className="h-4 w-4" aria-hidden />
            )}
            {askDevice ? 'Send text and go live' : 'Go live'}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-4">
        {askDevice ? (
          <Notice tone="warn">{DEVICE_WARNING}</Notice>
        ) : (
          <>
            <p className="text-sm leading-relaxed text-ink-muted">
              Others can follow this transcript on their own phone or laptop, without a microphone
              or passcode. Anyone with the link can read it, including the lines so far.
            </p>
            <p className="text-sm leading-relaxed text-ink-muted">
              The server keeps the text in memory only and deletes it an hour after you stop
              recording. No audio is shared.
            </p>
          </>
        )}
        {notice === 'over' && <Notice tone="warn">The previous live session is over.</Notice>}
        {notice === 'passcode' && (
          <PasscodeForm
            id="live-passcode"
            label="Going live needs the server's passcode"
            className="text-sm"
            onUnlocked={start}
          />
        )}
        {notice && typeof notice === 'object' && <Notice tone="danger">{notice.error}</Notice>}
      </div>
    </Dialog>
  );
}

function StatusLine() {
  const phase = useLiveStore((s) => s.phase);
  const viewers = useLiveStore((s) => s.viewers);
  const endedAt = useLiveStore((s) => s.endedAt);
  if (phase === 'starting') return <Badge size="md">Connecting…</Badge>;
  if (phase === 'elsewhere') return <Badge size="md">Live from another tab</Badge>;
  if (phase !== 'live') {
    return (
      <Badge size="md" tone="warn" dot pulse>
        {phase === 'reconnecting' ? 'Reconnecting…' : 'Not updating'}
      </Badge>
    );
  }
  const watching = `${viewers} watching`;
  return endedAt === undefined ? (
    <Badge size="md" tone="danger" dot pulse>
      Live · {watching}
    </Badge>
  ) : (
    <Badge size="md">Ended · {watching}</Badge>
  );
}

function CopyLinkButton({ url }: { url: string }) {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const t = setTimeout(() => setCopied(false), 1500);
    return () => clearTimeout(t);
  }, [copied]);
  const copy = () =>
    navigator.clipboard?.writeText(url).then(
      () => setCopied(true),
      () => {}, // clipboard blocked; the link can still be selected
    );
  return (
    <Button variant="primary" onClick={() => void copy()}>
      {copied ? (
        <Check className="h-4 w-4" aria-hidden />
      ) : (
        <Copy className="h-4 w-4" aria-hidden />
      )}
      {copied ? 'Copied' : 'Copy'}
    </Button>
  );
}

function SharingDialog({ onClose }: { onClose: () => void }) {
  const publisher = useLiveStore((s) => s.publisher);
  const code = useLiveStore((s) => s.code)!;
  const phase = useLiveStore((s) => s.phase);
  const endedAt = useLiveStore((s) => s.endedAt);
  // Rendered only after a click, so the browser's address is known.
  const url = `${window.location.origin}${livePagePath(code)}`;
  const canShare = typeof navigator.share === 'function';

  return (
    <Dialog
      open
      onClose={onClose}
      size="sm"
      title="You're live"
      footer={
        <>
          <Button
            variant="ghost"
            className="mr-auto -ml-2 enabled:text-danger-ink enabled:hover:bg-danger-soft"
            onClick={() => publisher?.stop()}
          >
            Stop sharing
          </Button>
          <Button onClick={onClose}>Done</Button>
        </>
      }
    >
      <div className="flex flex-col items-center gap-4">
        <StatusLine />
        {phase === 'confirm' && (
          <Notice tone="warn">
            <p>{DEVICE_WARNING}</p>
            <Button size="sm" className="mt-2" onClick={() => publisher?.confirmDevice()}>
              Send text and continue
            </Button>
          </Notice>
        )}
        {phase === 'passcode' && (
          <PasscodeForm
            id="live-passcode"
            label="Enter the passcode to continue sharing"
            className="w-full text-sm"
          />
        )}
        <QrCode text={url} label="QR code with the viewers' link" />
        <div className="flex w-full gap-2">
          <Input
            readOnly
            value={url}
            aria-label="Viewers' link"
            onClick={(e) => e.currentTarget.select()}
            className="min-w-0 flex-1 truncate text-sm!"
          />
          <CopyLinkButton url={url} />
        </div>
        {canShare && (
          <Button
            className="w-full"
            onClick={() => void navigator.share({ url }).catch(() => {}) /* closed */}
          >
            <Share2 className="h-4 w-4" aria-hidden /> Send link…
          </Button>
        )}
        <p className="text-center text-sm text-ink-muted">
          {endedAt === undefined
            ? 'When you stop recording, the link stays readable for an hour. Stop sharing closes it right away.'
            : `Readable until ${clock(endedAt + READABLE_MS)}. Start listening again to continue on the same link.`}
        </p>
      </div>
    </Dialog>
  );
}

function StoppingDialog({ onClose }: { onClose: () => void }) {
  return (
    <Dialog open onClose={onClose} size="sm" title="Stopping…">
      <p className="flex items-start gap-3 text-sm text-ink-muted" role="status">
        <Loader2 className="mt-0.5 h-4 w-4 shrink-0 animate-spin" aria-hidden />
        Telling the server to close the link. Until it answers, the link may still open; this is
        retried automatically.
      </p>
    </Dialog>
  );
}
