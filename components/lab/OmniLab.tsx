'use client';

import { useCallback, useEffect, useReducer, useRef, useState } from 'react';
import { Button, Card, SegmentedControl } from '@/components/ui';
import { openMicrophone, savedDeviceId, savedNoiseSuppression } from '@/lib/audio/devices';
import { SpeechRecorder, type Clip } from '@/lib/audio/vad';
import { loadVadSettings } from '@/lib/audio/vad-settings';
import {
  isFinished,
  labReducer,
  median,
  seconds,
  timingsMarkdown,
  type LabLine,
} from '@/lib/device/lab-lines';
import { downloadBytes, type CaptionModel } from '@/lib/device/models';
import type { DeviceEvent, DeviceRequest, SpokenLang } from '@/lib/device/protocol';
import {
  checkSupport,
  deleteModels,
  deleteOutdatedModels,
  storageProblem,
  type DeviceSupport,
} from '@/lib/device/support';

type Models =
  { state: 'off' } | { state: 'loading'; loadedBytes: number } | { state: 'ready'; loadMs: number };

/** What is feeding the speech detector. `stop` lets a line in progress finish first. */
interface Input {
  kind: 'mic' | 'file';
  stop: () => Promise<void>;
}

const LANGS = [
  { value: 'auto', label: 'Detect' },
  { value: 'ko', label: 'Korean' },
  { value: 'en', label: 'English' },
] as const satisfies readonly { value: SpokenLang; label: string }[];

const CAPTION_CHOICES = [
  { value: 'nano', label: 'Nano' },
  { value: 'full', label: 'Full' },
] as const satisfies readonly { value: CaptionModel; label: string }[];

const messageOf = (err: unknown) => (err instanceof Error ? err.message : String(err));

export function OmniLab() {
  const [support, setSupport] = useState<DeviceSupport | null>(null);
  const [models, setModels] = useState<Models>({ state: 'off' });
  const [captions, setCaptions] = useState<CaptionModel>('nano');
  const [lang, setLang] = useState<SpokenLang>('auto');
  const [input, setInput] = useState<Input['kind'] | 'opening' | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [lines, dispatch] = useReducer(labReducer, []);

  const worker = useRef<Worker | null>(null);
  const current = useRef<Input | null>(null);
  const mounted = useRef(false);
  const nextId = useRef(1);
  const spoken = useRef<SpokenLang>(lang);

  useEffect(() => {
    let gone = false;
    mounted.current = true;
    checkSupport().then(
      (s) => !gone && setSupport(s),
      (err) => !gone && setSupport({ ok: false, reason: messageOf(err) }),
    );
    return () => {
      gone = true;
      mounted.current = false;
      void current.current?.stop();
      current.current = null;
      worker.current?.terminate();
      worker.current = null;
    };
  }, []);

  const unload = () => {
    worker.current?.terminate();
    worker.current = null;
    setModels({ state: 'off' });
  };

  const load = async () => {
    setProblem(null);
    setNote(null);
    setModels({ state: 'loading', loadedBytes: 0 });
    try {
      await deleteOutdatedModels();
      const full = await storageProblem(downloadBytes(captions));
      if (full) throw new Error(full);
      await navigator.storage.persist();
    } catch (err) {
      setProblem(messageOf(err));
      setModels({ state: 'off' });
      return;
    }
    const w = new Worker(new URL('../../lib/device/worker.ts', import.meta.url), {
      type: 'module',
    });
    worker.current = w;
    const fail = (message: string) => {
      setProblem(message);
      unload();
    };
    w.onerror = (e) => fail(e.message || "The models' worker failed to start.");
    w.onmessage = ({ data }: MessageEvent<DeviceEvent>) => {
      if (data.type === 'progress') setModels({ state: 'loading', loadedBytes: data.loadedBytes });
      else if (data.type === 'ready') setModels({ state: 'ready', loadMs: data.loadMs });
      else if (data.type === 'load-error') fail(data.message);
      else dispatch({ type: 'event', event: data, at: performance.now() });
    };
    w.postMessage({ type: 'load', captions } satisfies DeviceRequest);
  };

  const onClip = useCallback(({ audio, durationMs }: Clip) => {
    const id = nextId.current++;
    dispatch({ type: 'add', line: { id, audioMs: durationMs, endedAt: performance.now() } });
    const request: DeviceRequest = { type: 'line', id, audio, lang: spoken.current };
    worker.current?.postMessage(request);
  }, []);

  /** Runs `open` and feeds its stream to the speech detector until it is stopped. */
  const listen = async (
    kind: Input['kind'],
    open: () => Promise<{ stream: MediaStream; begin?: () => void; close: () => void }>,
  ) => {
    setProblem(null);
    setNote(null);
    setInput('opening');
    let source: Awaited<ReturnType<typeof open>> | null = null;
    try {
      source = await open();
      const { close } = source;
      const recorder = await SpeechRecorder.create(source.stream, loadVadSettings(), { onClip });
      const self: Input = {
        kind,
        stop: async () => {
          await recorder.pause(); // hands over the line in progress
          await recorder.destroy();
          close();
        },
      };
      if (!mounted.current) return void (await self.stop()); // left the page meanwhile
      current.current = self;
      await recorder.start();
      source.begin?.();
      setInput(kind);
    } catch (err) {
      source?.close();
      current.current = null;
      setInput(null);
      setProblem(messageOf(err));
    }
  };

  const stop = async () => {
    const running = current.current;
    current.current = null;
    await running?.stop();
    setInput(null);
  };

  const listenToMic = () =>
    listen('mic', async () => {
      const stream = await openMicrophone({
        deviceId: savedDeviceId(),
        noiseSuppression: savedNoiseSuppression(),
      });
      return { stream, close: () => stream.getTracks().forEach((t) => t.stop()) };
    });

  // Plays the recording (silently) at normal speed, so lines arrive as they would in the meeting.
  const playFile = (file: File) =>
    listen('file', async () => {
      const ctx = new AudioContext();
      try {
        const player = ctx.createBufferSource();
        player.buffer = await ctx.decodeAudioData(await file.arrayBuffer());
        const out = ctx.createMediaStreamDestination();
        player.connect(out);
        player.onended = () => void stop();
        return {
          stream: out.stream,
          begin: () => player.start(),
          close: () => {
            player.onended = null;
            void ctx.close();
          },
        };
      } catch {
        void ctx.close();
        throw new Error("This file couldn't be read as audio.");
      }
    });

  const copyTimings = async () => {
    const gpu = support?.ok ? support.gpu : 'unknown';
    const text = timingsMarkdown(lines, {
      gpu,
      captions,
      pauseMs: loadVadSettings().redemptionMs,
    });
    try {
      await navigator.clipboard.writeText(text);
      setNote('Copied the timings. They include no speech or text.');
    } catch {
      setProblem("Couldn't copy to the clipboard.");
    }
  };

  const removeModels = async () => {
    unload();
    const removed = await deleteModels();
    setNote(removed ? 'Deleted the models from this browser.' : 'No models were saved.');
  };

  const ready = models.state === 'ready';
  const waiting = lines.filter((l) => !isFinished(l)).length;

  return (
    <main className="mx-auto flex w-full max-w-3xl flex-1 flex-col gap-5 px-4 py-8">
      <header>
        <h1 className="text-2xl font-bold">On-device lab</h1>
        <p className="mt-1 text-sm text-ink-muted">
          Captions and translation on this computer&apos;s own GPU. Audio and text stay in this tab.
        </p>
      </header>

      <Card className="flex flex-col gap-3">
        <h2 className="text-sm font-medium">Models</h2>
        <SegmentedControl
          label="Caption model"
          variant="soft"
          className="self-start"
          value={captions}
          onChange={(value) => {
            if (value === captions || input !== null || waiting > 0) return;
            unload();
            setCaptions(value);
          }}
          options={CAPTION_CHOICES}
        />
        <p role="status" className="text-sm text-ink-muted">
          {modelStatus(support, models, downloadBytes(captions))}
        </p>
        <div className="flex flex-wrap gap-2">
          <Button
            variant="primary"
            disabled={!support?.ok || models.state !== 'off'}
            onClick={() => void load()}
          >
            Load models
          </Button>
          <Button
            disabled={models.state === 'loading' || input !== null}
            onClick={() => void removeModels()}
          >
            Delete models
          </Button>
        </div>
      </Card>

      <Card className="flex flex-col gap-3">
        <h2 className="text-sm font-medium">Speech</h2>
        <SegmentedControl
          label="Language spoken"
          variant="soft"
          className="self-start"
          value={lang}
          onChange={(value) => {
            setLang(value);
            spoken.current = value;
          }}
          options={LANGS}
        />
        <div className="flex flex-wrap items-center gap-2">
          {input === null || input === 'opening' ? (
            <>
              <Button disabled={!ready || input !== null} onClick={() => void listenToMic()}>
                Listen to the microphone
              </Button>
              <label className="text-sm text-ink-muted">
                <span className="mr-2">or play a recording</span>
                <input
                  type="file"
                  accept="audio/*,video/mp4,video/webm"
                  disabled={!ready || input !== null}
                  onChange={(e) => {
                    const file = e.target.files?.[0];
                    e.target.value = '';
                    if (file) void playFile(file);
                  }}
                />
              </label>
            </>
          ) : (
            <Button variant="danger" onClick={() => void stop()}>
              {input === 'mic' ? 'Stop listening' : 'Stop the recording'}
            </Button>
          )}
        </div>
        <p className="text-sm text-ink-muted">
          Recordings play silently at normal speed, split into lines as in a real session.
        </p>
      </Card>

      {problem && (
        <p role="alert" className="text-sm text-danger">
          {problem}
        </p>
      )}
      {note && <p className="text-sm text-ink-muted">{note}</p>}

      <Card className="flex flex-col gap-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-sm font-medium">
            {lines.length} lines{waiting > 0 && `, ${waiting} still running`}
          </h2>
          <div className="flex gap-2">
            <Button size="sm" disabled={lines.length === 0} onClick={() => void copyTimings()}>
              Copy timings
            </Button>
            <Button
              size="sm"
              disabled={lines.length === 0 || waiting > 0}
              onClick={() => dispatch({ type: 'clear' })}
            >
              Clear
            </Button>
          </div>
        </div>
        <Medians lines={lines} />
        <ol className="flex flex-col gap-4">
          {lines.map((line) => (
            <LineResult key={line.id} line={line} />
          ))}
        </ol>
      </Card>
    </main>
  );
}

function modelStatus(support: DeviceSupport | null, models: Models, bytes: number): string {
  const gb = (n: number) => (n / 1e9).toFixed(1);
  if (!support) return 'Checking this computer…';
  if (!support.ok) return support.reason;
  if (models.state === 'ready') return `Ready on ${support.gpu}, in ${seconds(models.loadMs)}.`;
  if (models.state === 'off') {
    return `GPU: ${support.gpu}. Downloads ${gb(bytes)} GB once, then reuses it.`;
  }
  return models.loadedBytes < bytes * 0.99
    ? `Loading ${gb(models.loadedBytes)} of ${gb(bytes)} GB…`
    : 'Preparing the models…';
}

function Medians({ lines }: { lines: LabLine[] }) {
  const stats = [
    ['First caption word', median(lines.map((l) => l.captionFirstMs))],
    ['Caption', median(lines.map((l) => l.captionMs))],
    ['Translation starts', median(lines.map((l) => l.translationFirstMs))],
    ['Translation', median(lines.map((l) => l.translationMs))],
  ] as const;
  return (
    <div>
      <dl className="grid grid-cols-2 gap-3 md:grid-cols-4">
        {stats.map(([name, ms]) => (
          <div key={name}>
            <dt className="text-xs text-ink-muted">{name}</dt>
            <dd className="text-lg font-medium tabular-nums">{seconds(ms)}</dd>
          </div>
        ))}
      </dl>
      <p className="mt-2 text-xs text-ink-muted">
        Medians, from when a line ends. The pause that ends it comes on top.
      </p>
    </div>
  );
}

function LineResult({ line }: { line: LabLine }) {
  return (
    <li className="border-t border-line pt-3">
      <p className="text-xs text-ink-muted tabular-nums">
        {seconds(line.audioMs)} of speech · waited {seconds(line.waitedMs)} · caption{' '}
        {seconds(line.captionMs)} · translation starts {seconds(line.translationFirstMs)}, ends{' '}
        {seconds(line.translationMs)}
      </p>
      <p className="mt-1">{line.caption || (line.captionMs !== undefined && 'No speech heard.')}</p>
      <p className="text-ink-muted">{line.translation}</p>
      {line.unsure && <p className="text-xs text-ink-muted">Check the day of the week.</p>}
      {line.error && <p className="text-sm text-danger">{line.error}</p>}
    </li>
  );
}
