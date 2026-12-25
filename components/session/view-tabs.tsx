import { AudioLines, Sparkles } from 'lucide-react';
import type { ReactNode } from 'react';
import { cx, type SegmentOption } from '../ui';

export type TabId = 'transcript' | 'summary';

const TAB_ICON = 'h-4 w-4';
export const TABS: readonly SegmentOption<TabId>[] = [
  {
    value: 'transcript',
    label: 'Transcript',
    icon: <AudioLines className={TAB_ICON} aria-hidden />,
    id: 'tab-transcript',
    controls: 'panel-transcript',
  },
  {
    value: 'summary',
    label: 'Summary',
    icon: <Sparkles className={TAB_ICON} aria-hidden />,
    id: 'tab-summary',
    controls: 'panel-summary',
  },
];

/** A tab's content. Stays mounted while hidden, which keeps its scroll position and work. */
export function TabPanel({ id, tab, children }: { id: TabId; tab: TabId; children: ReactNode }) {
  return (
    <div
      role="tabpanel"
      id={`panel-${id}`}
      aria-labelledby={`tab-${id}`}
      className={cx('absolute inset-0 flex-col', tab === id ? 'flex' : 'hidden')}
    >
      {children}
    </div>
  );
}
