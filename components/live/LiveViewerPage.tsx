'use client';

import { CircleOff, History, Loader2, MicOff, Radio, Users, WifiOff } from 'lucide-react';
import { useParams } from 'next/navigation';
import { useState, type ReactNode } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { useLiveViewer, useViewerStore } from '@/lib/live/use-live-viewer';
import { useSessionStore } from '@/lib/session/store';
import { LayoutToggle, TextSizeButton } from '../controls/DisplayButtons';
import { ViewFilterMenu } from '../controls/ViewFilterMenu';
import { Logo } from '../Logo';
import { Banner } from '../session/Banner';
import { SessionFrame } from '../session/SessionFrame';
import { TabPanel, TABS, type TabId } from '../session/view-tabs';
import { StatusScreen } from '../StatusScreen';
import { ThemeToggle } from '../ThemeToggle';
import { TranscriptList } from '../transcript/TranscriptList';
import { Badge, Button, Card, SegmentedControl } from '../ui';

/** The read-only page behind a live link. */
export function LiveViewerPage() {
  const { code } = useParams<{ code: string }>();
  const retry = useLiveViewer(code);
  const phase = useViewerStore((s) => s.phase);
  const ready = useViewerStore((s) => s.meta !== null);

  if (ready) return <Viewer />;
  const again = (
    <Button className="flex-1" variant="primary" onClick={retry}>
      Try again
    </Button>
  );
  switch (phase) {
    case 'stopped':
    case 'expired':
      return (
        <StatusScreen icon={<CircleOff />} title="This live session is over" actions={null}>
          The transcript is no longer available. Ask the host if you need a copy.
        </StatusScreen>
      );
    case 'missing':
      return (
        <StatusScreen icon={<CircleOff />} title="Nothing live here" actions={again}>
          Check the link, or ask the host whether they are still sharing.
        </StatusScreen>
      );
    case 'full':
      return (
        <StatusScreen icon={<Users />} title="This session is full" actions={again}>
          Too many people are watching right now. You’ll get in when there is room.
        </StatusScreen>
      );
    default:
      return (
        <main className="flex flex-1 items-center justify-center bg-canvas" role="status">
          <p className="flex animate-fade-in items-center gap-2 text-sm text-ink-muted">
            <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> Joining the live session…
          </p>
        </main>
      );
  }
}

function LiveBadge() {
  const phase = useViewerStore((s) => s.phase);
  const status = useViewerStore((s) => s.meta?.status);
  const away = useViewerStore((s) => s.meta?.hostAway);
  if (status === 'ended') return <Badge>Ended</Badge>;
  if (phase !== 'open' || away) {
    return (
      <Badge tone="warn" dot>
        Offline
      </Badge>
    );
  }
  if (status === 'listening') {
    return (
      <Badge tone="danger" dot pulse>
        <span className="font-semibold tracking-wide">LIVE</span>
      </Badge>
    );
  }
  return (
    <Badge tone="warn" dot>
      {status === 'paused' ? 'Paused' : 'Waiting'}
    </Badge>
  );
}

function ViewerBanners() {
  const phase = useViewerStore((s) => s.phase);
  const meta = useViewerStore((s) => s.meta);
  const until = useViewerStore((s) => s.readableUntil);
  if (!meta) return null;
  return (
    <>
      {phase !== 'open' ? (
        <Banner tone="warn" icon={<WifiOff />}>
          <span>Connection lost. Reconnecting; you’ll catch up on anything you miss.</span>
        </Banner>
      ) : meta.status === 'ended' ? (
        <Banner tone="neutral" icon={<Radio />}>
          <span>
            The session has ended.
            {until !== null &&
              ` You can read it until ${new Date(until).toLocaleTimeString(undefined, {
                hour: '2-digit',
                minute: '2-digit',
              })}.`}
          </span>
        </Banner>
      ) : meta.hostAway ? (
        <Banner tone="warn" icon={<WifiOff />}>
          <span>The host is disconnected. New lines appear when they return.</span>
        </Banner>
      ) : null}
      {meta.trimmed && (
        <Banner tone="neutral" icon={<History />}>
          <span>This is a long session, so its earliest lines aren’t shown.</span>
        </Banner>
      )}
    </>
  );
}

function EmptyTranscript() {
  const status = useViewerStore((s) => s.meta?.status);
  const ended = status === 'ended';
  const text: [ReactNode, string] = ended
    ? ['Nothing was said', 'The session ended before there were any lines.']
    : status === 'listening'
      ? ['Listening…', 'Each sentence appears here a moment after the speaker pauses.']
      : ['Waiting for the host', 'Lines appear here once they start listening.'];
  return (
    <div className="flex h-full animate-fade-in flex-col items-center justify-center px-6 text-center">
      <span className="relative mb-6 flex h-24 w-24 items-center justify-center" aria-hidden>
        <span
          className={ended ? '' : 'absolute inset-0 animate-breathe rounded-full bg-lavender'}
        />
        <span className="absolute inset-3 rounded-full bg-lavender-strong" />
        {ended ? (
          <MicOff className="relative h-8 w-8 text-accent-ink" strokeWidth={1.75} />
        ) : (
          <Radio className="relative h-8 w-8 text-accent-ink" strokeWidth={1.75} />
        )}
      </span>
      <p className="text-lg font-semibold tracking-tight text-ink">{text[0]}</p>
      <p className="mt-1.5 max-w-xs text-sm text-ink-muted">{text[1]}</p>
    </div>
  );
}

function Viewer() {
  const title = useSessionStore((s) => s.session?.title);
  const summary = useViewerStore((s) => s.summary);
  const [picked, setTab] = useState<TabId>('transcript');
  const tab = summary ? picked : 'transcript';

  return (
    <SessionFrame
      className="[--bottom-inset:max(1.5rem,env(safe-area-inset-bottom))]"
      top={
        <>
          <header className="flex min-h-14 items-center gap-2.5 py-1.5 pl-2">
            <Logo variant="mark" className="h-7 shrink-0" />
            <h1 className="min-w-0 flex-1 truncate text-[1.0625rem] font-semibold tracking-tight text-ink">
              {title || 'Live session'}
            </h1>
            <LiveBadge />
            <ThemeToggle />
          </header>
          <div className="flex flex-wrap items-center gap-2 px-1 pb-2.5">
            {summary && (
              <SegmentedControl
                role="tablist"
                label="Session view"
                value={tab}
                onChange={setTab}
                options={TABS}
                variant="soft"
              />
            )}
            {tab === 'transcript' && (
              <div className="flex min-w-0 grow items-center gap-2 max-md:basis-full">
                <ViewFilterMenu />
                <LayoutToggle />
                <div className="flex-1" />
                <TextSizeButton />
              </div>
            )}
          </div>
          <ViewerBanners />
        </>
      }
    >
      <TabPanel id="transcript" tab={tab}>
        <TranscriptList empty={<EmptyTranscript />} />
      </TabPanel>
      {summary && (
        <TabPanel id="summary" tab={tab}>
          <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 pt-[calc(var(--top-inset)+1rem)] pb-[calc(var(--bottom-inset)+1rem)]">
            <Card className="mx-auto max-w-3xl p-5 md:p-7">
              <article
                data-testid="shared-summary"
                className="summary-prose prose prose-sm max-w-none md:prose-base"
              >
                <ReactMarkdown remarkPlugins={[[remarkGfm, { singleTilde: false }]]}>
                  {summary}
                </ReactMarkdown>
              </article>
            </Card>
          </div>
        </TabPanel>
      )}
    </SessionFrame>
  );
}
