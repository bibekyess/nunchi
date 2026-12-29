'use client';

import { DatabaseZap, KeyRound, MonitorX, RotateCw, TriangleAlert, WifiOff } from 'lucide-react';
import { useEffect, useSyncExternalStore } from 'react';
import { needsNetwork } from '@/lib/engines/registry';
import { useEndpointSettings, useEngineChoice } from '@/lib/settings/use-engine-settings';
import { useSessionStore, type SaveProblem } from '@/lib/session/store';
import { PasscodeForm } from '../PasscodeForm';
import { useIsOnDevice } from '../on-device-hooks';
import { LiveBanner } from '../live/LiveBanner';
import { Button } from '../ui';
import { Banner } from './Banner';
import { useController } from './controller-context';
import { OnDeviceBanner } from './OnDeviceBanner';

function subscribeOnline(cb: () => void) {
  window.addEventListener('online', cb);
  window.addEventListener('offline', cb);
  return () => {
    window.removeEventListener('online', cb);
    window.removeEventListener('offline', cb);
  };
}

const SAVE_PROBLEM_TEXT: Record<SaveProblem, string> = {
  unavailable:
    "This session can't be saved on this device (storage is blocked). Keep this tab open until you're done.",
  failing: 'Saving to this device is failing. Retrying; keep this tab open.',
};

export function Banners() {
  const controller = useController();
  const interrupted = useSessionStore((s) => s.interrupted);
  const setInterrupted = useSessionStore((s) => s.setInterrupted);
  const sharingStopped = useSessionStore((s) => s.sharingStopped);
  const setSharingStopped = useSessionStore((s) => s.setSharingStopped);
  const saveProblem = useSessionStore((s) => s.saveProblem);
  const needsToken = useSessionStore((s) => s.needsAccessToken);
  const setNeedsToken = useSessionStore((s) => s.setNeedsAccessToken);
  const failed = useSessionStore((s) => s.ids.filter((id) => s.byId[id].status === 'error').length);
  const online = useSyncExternalStore(
    subscribeOnline,
    () => navigator.onLine,
    () => true,
  );
  // On-device engines keep working offline; only warn when something waits for the network.
  const usesNetwork = needsNetwork(useEngineChoice(), useEndpointSettings());
  const onDevice = useIsOnDevice();

  // The interruption notice clears itself after a while; listening already restarted.
  useEffect(() => {
    if (!interrupted) return;
    const t = setTimeout(() => setInterrupted(false), 8000);
    return () => clearTimeout(t);
  }, [interrupted, setInterrupted]);

  return (
    <>
      {onDevice && <OnDeviceBanner />}
      <LiveBanner />
      {!online && usesNetwork && (
        <Banner tone="warn" icon={<WifiOff />}>
          <span>Offline. Speech is kept and sent when the connection returns.</span>
        </Banner>
      )}
      {saveProblem && (
        <Banner tone="warn" icon={<DatabaseZap />}>
          <span>{SAVE_PROBLEM_TEXT[saveProblem]}</span>
        </Banner>
      )}
      {interrupted && (
        <Banner tone="warn" icon={<TriangleAlert />} onDismiss={() => setInterrupted(false)}>
          <span>Listening was interrupted and has restarted. Some speech may be missing.</span>
        </Banner>
      )}
      {sharingStopped && (
        <Banner tone="neutral" icon={<MonitorX />} onDismiss={() => setSharingStopped(false)}>
          <span>Tab sharing stopped, so listening is paused.</span>
          <Button size="sm" onClick={() => void controller.resume()}>
            Share again
          </Button>
        </Banner>
      )}
      {needsToken && (
        <Banner tone="accent" icon={<KeyRound />}>
          <PasscodeForm
            id="access-token"
            label="Passcode required"
            inline
            className="flex-1 py-1"
            onUnlocked={() => {
              setNeedsToken(false);
              controller.queue.retryAllFailed();
            }}
          />
        </Banner>
      )}
      {failed > 0 && !needsToken && (
        <Banner tone="danger" icon={<TriangleAlert />}>
          <span>
            {failed} {failed === 1 ? 'line' : 'lines'} failed.
          </span>
          <Button size="sm" onClick={() => controller.queue.retryAllFailed()}>
            <RotateCw className="h-4 w-4" aria-hidden /> Retry all failed
          </Button>
        </Banner>
      )}
    </>
  );
}
