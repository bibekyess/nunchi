import { useEffect, useState } from 'react';
import type { CaptionModel } from '@/lib/device/models';
import { useDeviceModels } from '@/lib/device/runtime';
import { areModelsSaved } from '@/lib/device/storage';
import { checkSupport, type DeviceSupport } from '@/lib/device/support';
import { useOnDevice } from '@/lib/settings/on-device';
import { useHydrated } from '@/lib/settings/use-engine-settings';

/** Whether the On-device switch is on. False until hydration, like `useEngineChoice`. */
export function useIsOnDevice(): boolean {
  const hydrated = useHydrated();
  const on = useOnDevice((s) => s.on);
  return hydrated && on;
}

/** Whether this browser can run the models; null while checking. */
export function useDeviceSupport(): DeviceSupport | null {
  const [support, setSupport] = useState<DeviceSupport | null>(null);
  useEffect(() => {
    let gone = false;
    checkSupport()
      .catch((err): DeviceSupport => ({
        ok: false,
        reason: err instanceof Error ? err.message : String(err),
      }))
      .then((s) => !gone && setSupport(s));
    return () => {
      gone = true;
    };
  }, []);
  return support;
}

/** Whether the files for `captions` are in this browser; null while checking. */
export function useModelsSaved(captions: CaptionModel): boolean | null {
  // Every change except download progress, which would check again on each percent.
  const change = useDeviceModels((models) => (models.state === 'loading' ? 'loading' : models));
  const [checked, setChecked] = useState<{ captions: CaptionModel; saved: boolean } | null>(null);
  useEffect(() => {
    let gone = false;
    areModelsSaved(captions)
      .catch(() => false) // storage is blocked
      .then((saved) => !gone && setChecked({ captions, saved }));
    return () => {
      gone = true;
    };
  }, [captions, change]);
  return checked?.captions === captions ? checked.saved : null;
}
