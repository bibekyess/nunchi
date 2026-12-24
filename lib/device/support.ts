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

/**
 * Phones and tablets don't have the memory for the models, so they never see the switch. iPads
 * call themselves Macs, but a Mac has no touch screen.
 */
export function isPhoneOrTablet(nav: Navigator = navigator): boolean {
  if (/Android|iPhone|iPad|iPod|Mobile/i.test(nav.userAgent)) return true;
  return /Macintosh/.test(nav.userAgent) && nav.maxTouchPoints > 1;
}
