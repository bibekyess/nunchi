// The On-device switch, stored apart from the engine choice: turning it off brings back the
// Server or Custom setup exactly as it was.
import { create } from 'zustand';
import { readJson, writeJson } from '@/lib/browser/storage';
import type { CaptionModel } from '@/lib/device/models';

export const ON_DEVICE_KEY = 'nunchi.onDevice';

export interface OnDeviceSettings {
  on: boolean;
  captions: CaptionModel;
}

export const DEFAULT_ON_DEVICE: OnDeviceSettings = { on: false, captions: 'nano' };

export function sanitizeOnDevice(raw: unknown): OnDeviceSettings {
  const { on, captions } = (raw ?? {}) as Partial<Record<keyof OnDeviceSettings, unknown>>;
  return { on: on === true, captions: captions === 'full' ? 'full' : 'nano' };
}

const load = () => readJson(ON_DEVICE_KEY, sanitizeOnDevice);

export const useOnDevice = create<OnDeviceSettings>()(load);

export const getOnDevice = useOnDevice.getState;

export function saveOnDevice(settings: OnDeviceSettings) {
  writeJson(ON_DEVICE_KEY, settings);
  useOnDevice.setState(settings);
}

// Another tab changed it. Only switching on is followed: a tab that is listening on the device
// must never start sending audio to a server because of a click somewhere else.
if (typeof window !== 'undefined') {
  window.addEventListener('storage', (e) => {
    if (e.key !== ON_DEVICE_KEY) return;
    const saved = load();
    if (saved.on) useOnDevice.setState(saved);
  });
}
