import type { Metadata } from 'next';
import { Suspense } from 'react';
import { LiveViewerPage } from '@/components/live/LiveViewerPage';

export const metadata: Metadata = {
  title: 'Live · nunchi',
  // The address is the key to the transcript: keep it out of search engines and other sites' logs.
  robots: { index: false, follow: false },
  referrer: 'no-referrer',
};

export default function LivePage() {
  // LiveViewerPage reads the code with useParams; Suspense keeps that out of the static shell.
  return (
    <Suspense fallback={null}>
      <LiveViewerPage />
    </Suspense>
  );
}
