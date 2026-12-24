'use client';

import { downloadBytes, type CaptionModel } from '@/lib/device/models';
import { removeModels, useDeviceModels, type DeviceModels } from '@/lib/device/runtime';
import { isPhoneOrTablet } from '@/lib/device/support';
import { useSessionStore } from '@/lib/session/store';
import { useOnDevice, type OnDeviceSettings as Settings } from '@/lib/settings/on-device';
import { useDeviceSupport, useModelsSaved } from '../on-device-hooks';
import { Button, cx, SegmentedControl, Switch } from '../ui';

const CAPTION_MODELS = [
  { value: 'nano', label: 'Nano' },
  { value: 'full', label: 'Full' },
] as const satisfies readonly { value: CaptionModel; label: string }[];

const BUSY = 'Stop listening to change this.';

interface Props {
  /** The dialog's draft; nothing applies until it is saved. */
  value: Settings;
  onChange: (value: Settings) => void;
}

/** The On-device switch. Phones never see it, unless it is somehow on and has to be turned off. */
export function OnDeviceSettings(props: Props) {
  if (isPhoneOrTablet() && !props.value.on) return null;
  return <OnDeviceSwitch {...props} />;
}

function OnDeviceSwitch({ value, onChange }: Props) {
  const support = useDeviceSupport();
  const busy = useSessionStore((s) => s.recorder !== 'idle' && s.recorder !== 'error');
  const description = busy
    ? BUSY
    : support && !support.ok
      ? support.reason
      : 'Captions, translation and summary run in this browser. Korean and English only.';

  return (
    <section>
      <Switch
        label="On-device"
        description={description}
        checked={value.on}
        // Turning it off is always possible, even where the models can't run.
        disabled={busy || (!value.on && !support?.ok)}
        onChange={(on) => onChange({ ...value, on })}
      />
      {value.on && (
        <Models
          captions={value.captions}
          onCaptions={(captions) => onChange({ ...value, captions })}
          busy={busy}
        />
      )}
    </section>
  );
}

/** The caption model, and how the models are doing. */
function Models({
  captions,
  onCaptions,
  busy,
}: {
  captions: CaptionModel;
  onCaptions: (captions: CaptionModel) => void;
  busy: boolean;
}) {
  const running = useDeviceModels();
  const saved = useModelsSaved(captions);
  // What is running describes the saved settings, not a model only picked in the draft.
  const inUse = useOnDevice((s) => s.on && s.captions === captions);
  const models: DeviceModels = inUse ? running : { state: 'off' };

  return (
    <div className="mt-3 flex animate-fade-in flex-col gap-3 rounded-2xl bg-surface-2 p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-sm font-medium">Caption model</h3>
        <SegmentedControl
          label="Caption model"
          variant="soft"
          tone="accent"
          value={captions}
          onChange={onCaptions}
          options={CAPTION_MODELS.map((o) => ({ ...o, disabled: busy, hint: BUSY }))}
        />
      </div>
      <div className="flex min-h-9 items-center justify-between gap-3">
        <p
          className={cx(
            'min-w-0 text-sm break-words tabular-nums',
            models.state === 'failed' ? 'text-danger-ink' : 'text-ink-muted',
          )}
        >
          {statusText(models, saved, captions)}
        </p>
        {saved && (
          <Button
            size="sm"
            className="shrink-0"
            disabled={busy}
            onClick={() => void removeModels()}
          >
            Delete models
          </Button>
        )}
      </div>
      {models.state === 'loading' && <ProgressBar percent={models.percent} />}
    </div>
  );
}

function statusText(models: DeviceModels, saved: boolean | null, captions: CaptionModel): string {
  switch (models.state) {
    case 'loading':
      return `Loading ${models.percent}%`;
    case 'ready':
      return 'Ready';
    case 'failed':
      return `${models.reason.replace(/\.$/, '')}. Save to try again.`;
    case 'off':
      if (saved === null) return 'Checking…';
      if (saved) return 'Saved on this device';
      return `Downloads ${(downloadBytes(captions) / 1e9).toFixed(1)} GB once, when you save.`;
  }
}

function ProgressBar({ percent }: { percent: number }) {
  return (
    <div
      role="progressbar"
      aria-label="Loading models"
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={percent}
      className="h-1 overflow-hidden rounded-full bg-ink/[0.08]"
    >
      <div
        className="h-full rounded-full bg-accent transition-[width] duration-300 ease-out"
        style={{ width: `${percent}%` }}
      />
    </div>
  );
}
