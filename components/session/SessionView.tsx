'use client';

import { useParams } from 'next/navigation';
import { useState } from 'react';
import { LayoutToggle, TextSizeButton } from '../controls/DisplayButtons';
import { LanguageMenu } from '../controls/LanguageMenu';
import { RecordBar } from '../controls/RecordBar';
import { ViewFilterMenu } from '../controls/ViewFilterMenu';
import { GoLiveButton } from '../live/GoLiveButton';
import { SummaryPanel } from '../summary/SummaryPanel';
import { TranscriptList } from '../transcript/TranscriptList';
import { SegmentedControl } from '../ui';
import { Banners } from './Banners';
import { SessionControllerProvider } from './controller-context';
import { MicErrorScreen } from './MicErrorScreen';
import { SessionFrame } from './SessionFrame';
import { SessionHeader } from './SessionHeader';
import { TabPanel, TABS, type TabId } from './view-tabs';

/** Cuckoo-style toolbar: what to show on the left, reading controls on the right. */
function Toolbar() {
  return (
    <div className="flex min-w-0 grow basis-full items-center gap-2 md:basis-0 md:pl-1">
      <ViewFilterMenu />
      <LayoutToggle />
      <div className="flex-1" />
      <LanguageMenu />
      <TextSizeButton />
    </div>
  );
}

export function SessionView() {
  const { id } = useParams<{ id: string }>();
  const [tab, setTab] = useState<TabId>('transcript');
  return (
    <SessionControllerProvider sessionId={id}>
      <SessionLayout tab={tab} onTab={setTab} />
    </SessionControllerProvider>
  );
}

function SessionLayout({ tab, onTab }: { tab: TabId; onTab: (tab: TabId) => void }) {
  return (
    <SessionFrame
      className="[--bottom-inset:calc(max(0.75rem,env(safe-area-inset-bottom))+6rem)]"
      top={
        <>
          <SessionHeader />
          <div className="flex flex-wrap items-center gap-x-2 gap-y-2 px-1 pb-2.5">
            <SegmentedControl
              role="tablist"
              label="Session view"
              value={tab}
              onChange={onTab}
              options={TABS}
              variant="soft"
            />
            <GoLiveButton className="ml-auto md:hidden" />
            {tab === 'transcript' && <Toolbar />}
          </div>
          <Banners />
        </>
      }
    >
      <TabPanel id="transcript" tab={tab}>
        <TranscriptList />
      </TabPanel>
      <TabPanel id="summary" tab={tab}>
        <SummaryPanel />
      </TabPanel>
      <RecordBar />
      <MicErrorScreen />
    </SessionFrame>
  );
}
