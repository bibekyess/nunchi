'use client';

import { CircleAlert, Download, Loader2 } from 'lucide-react';
import { useEffect } from 'react';
import { downloadBytes } from '@/lib/device/models';
import { ensureModels, loadModels, useDeviceModels } from '@/lib/device/runtime';
import { MAX_PENDING_CLIPS } from '@/lib/pipeline/queue';
import { useOnDevice } from '@/lib/settings/on-device';
import { useModelsSaved } from '../on-device-hooks';
import { Button } from '../ui';
import { Banner } from './Banner';

/** Gets the on-device models going when a session opens, and says why lines may have to wait. */
export function OnDeviceBanner() {
  const captions = useOnDevice((s) => s.captions);
  const models = useDeviceModels();
  const saved = useModelsSaved(captions);

  useEffect(() => {
    ensureModels().catch(() => {}); // shown below
  }, []);

  const load = () => void loadModels(captions);

  if (models.state === 'loading') {
    return (
      <Banner tone="neutral" role="note" icon={<Loader2 className="animate-spin" />}>
        <span className="tabular-nums">
          Loading the on-device models, {models.percent}%. You can start now; lines appear when
          they&apos;re ready, but only the latest {MAX_PENDING_CLIPS} are kept until then.
        </span>
      </Banner>
    );
  }
  if (models.state === 'failed') {
    return (
      <Banner tone="danger" icon={<CircleAlert />}>
        <span>On-device processing failed: {models.reason}</span>
        <Button size="sm" onClick={load}>
          Try again
        </Button>
      </Banner>
    );
  }
  if (models.state === 'off' && saved === false) {
    return (
      <Banner tone="warn" icon={<Download />}>
        <span>The on-device models aren&apos;t downloaded.</span>
        <Button size="sm" onClick={load}>
          Download {(downloadBytes(captions) / 1e9).toFixed(1)} GB
        </Button>
      </Banner>
    );
  }
  return null;
}
