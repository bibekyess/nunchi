'use client';

import { useState } from 'react';
import { loadModels, unloadModels } from '@/lib/device/runtime';
import type { EngineSettings } from '@/lib/settings/engine-settings';
import { getOnDevice, saveOnDevice } from '@/lib/settings/on-device';
import { useEngineSettings } from '@/lib/settings/use-engine-settings';
import { Button, Dialog } from '../ui';
import { OnDeviceSettings } from './OnDeviceSettings';
import { hasEngineIssues, TaskEngines } from './TaskEngines';

/** Where the work is done: all of it on this device, or per task on a server. */
export function ProcessingDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const setSettings = useEngineSettings((s) => s.setSettings);
  const [engines, setEngines] = useState<EngineSettings>(() => {
    const { choice, endpoints } = useEngineSettings.getState();
    return { choice, endpoints };
  });
  const [onDevice, setOnDevice] = useState(getOnDevice);
  const [showProblems, setShowProblems] = useState(false);

  const save = () => {
    // While on-device is on the tasks are hidden, so their draft is neither checked nor saved.
    if (!onDevice.on) {
      if (hasEngineIssues(engines)) {
        setShowProblems(true);
        return;
      }
      setSettings(engines);
    }
    const wasOn = getOnDevice().on;
    saveOnDevice(onDevice);
    // Does nothing when this model is already loaded. A failure shows in the models' state.
    if (onDevice.on) void loadModels(onDevice.captions);
    else if (wasOn) unloadModels();
    onClose();
  };

  return (
    <Dialog
      open={open}
      onClose={onClose}
      title="Processing"
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" onClick={save}>
            Save
          </Button>
        </>
      }
    >
      <OnDeviceSettings value={onDevice} onChange={setOnDevice} />
      {!onDevice.on && (
        <TaskEngines draft={engines} setDraft={setEngines} showProblems={showProblems} />
      )}
    </Dialog>
  );
}
