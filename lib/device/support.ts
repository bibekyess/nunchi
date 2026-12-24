import { DOWNLOAD_BYTES, MODEL_CACHE } from './models';

export type DeviceSupport = { ok: true; gpu: string } | { ok: false; reason: string };

interface GpuAdapterLike {
  features: { has(name: string): boolean };
  info?: {
    vendor?: string;
    architecture?: string;
    description?: string;
    isFallbackAdapter?: boolean;
  };
}
type GpuNavigator = Navigator & {
  gpu?: { requestAdapter(options?: object): Promise<GpuAdapterLike | null> };
};

/** Can this browser run the models? Downloads nothing. */
export async function checkSupport(nav: Navigator = navigator): Promise<DeviceSupport> {
  const gpu = (nav as GpuNavigator).gpu;
  if (!gpu) return { ok: false, reason: 'This browser has no WebGPU. Try Chrome or Edge.' };
  const adapter = await gpu.requestAdapter({ powerPreference: 'high-performance' });
  if (!adapter || adapter.info?.isFallbackAdapter) {
    return { ok: false, reason: 'No usable graphics chip was found.' };
  }
  if (!adapter.features.has('shader-f16')) {
    return { ok: false, reason: 'This graphics chip lacks 16-bit math (shader-f16).' };
  }
  const { vendor, architecture, description } = adapter.info ?? {};
  const name = description || [vendor, architecture].filter(Boolean).join(' ');
  return { ok: true, gpu: name || 'unknown' };
}

/** Why the download won't fit, or null. Files that are already saved don't count against it. */
export async function storageProblem(storage: StorageManager = navigator.storage) {
  const { quota = 0, usage = 0 } = await storage.estimate();
  if (quota >= DOWNLOAD_BYTES) return null;
  const gb = (n: number) => (n / 1e9).toFixed(1);
  return `The models need ${gb(DOWNLOAD_BYTES)} GB, but this browser allows ${gb(quota)} GB (${gb(usage)} GB used).`;
}

export const deleteModels = () => caches.delete(MODEL_CACHE);
