import { MicError, saveDeviceId, savedDeviceId, savedNoiseSuppression } from '@/lib/audio/devices';
import {
  micEnded,
  openAudioInput,
  savedAudioSource,
  tabEnded,
  type AudioInput,
} from '@/lib/audio/sources';
import { SpeechRecorder } from '@/lib/audio/vad';
import { loadVadSettings, type VadSettings } from '@/lib/audio/vad-settings';
import { getEngines } from '@/lib/engines/registry';
import { LivePreview } from '@/lib/pipeline/live-preview';
import { CONCURRENCY, PipelineQueue } from '@/lib/pipeline/queue';
import { getEngineChoice } from '@/lib/settings/use-engine-settings';
import { sessionStore } from '@/lib/session/store';
import { waitForOnline } from '@/lib/browser/online';
import { ScreenWakeLock } from '@/lib/browser/wake-lock';

/** If no audio frame arrives this long after the page becomes visible, the mic was cut. */
const STALL_MS = 1500;

/**
 * Owns everything with a lifetime outside React for one live session: the mic recorder,
 * the job queue and the wake lock. State the UI needs goes into the session store.
 */
export class SessionController {
  readonly queue: PipelineQueue;
  /** Faint draft of the line being spoken, before the pause that ends it. */
  private readonly preview: LivePreview;
  private recorder: SpeechRecorder | null = null;
  private input: AudioInput | null = null;
  private readonly wakeLock = new ScreenWakeLock();
  private lastFrameAt = 0;
  /** Pending check that audio resumed after the page became visible. */
  private stallTimer: ReturnType<typeof setTimeout> | null = null;
  private busy = false;
  /** Set by dispose(); a start() still in progress checks it after every step. */
  private disposed = false;
  /** Whether the queue rejoins lines cut mid-word; follows the Audio settings live. */
  private rejoinEnabled = loadVadSettings().rejoin;
  private livePreviewEnabled = loadVadSettings().livePreview;

  constructor() {
    this.queue = new PipelineQueue({
      getState: sessionStore.getState,
      engines: getEngines,
      newId: () => crypto.randomUUID(),
      sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
      waitForOnline,
      rejoinEnabled: () => this.rejoinEnabled,
    });
    this.preview = new LivePreview({
      audio: () => this.recorder?.speechSoFar() ?? null,
      speech: () => getEngines().speech,
      options: () => this.queue.draftOptions(),
      previousText: () => this.queue.lastSource(),
      // Drafts are extra work: skip them offline, while real lines wait to be transcribed, or on
      // the device, where one GPU does everything.
      canRun: () =>
        this.livePreviewEnabled &&
        getEngines().speech.id !== 'device' &&
        (!getEngines().speech.needsNetwork || navigator.onLine) &&
        this.queue.activeTranscriptions < CONCURRENCY,
      onDraft: (text) => this.store.setLiveDraft(text),
    });
    document.addEventListener('visibilitychange', this.onVisibility);
  }

  private get store() {
    return sessionStore.getState();
  }

  async start() {
    if (this.disposed || this.busy || this.recorder) return;
    this.busy = true;
    this.store.setRecorder('starting');
    try {
      const input = await openAudioInput(savedAudioSource(), {
        deviceId: savedDeviceId(),
        noiseSuppression: savedNoiseSuppression(),
      });
      if (this.disposed) {
        // Left the page while the browser was opening the mic: close it again.
        input.dispose();
        return;
      }
      for (const track of input.micTracks) track.addEventListener('ended', this.onMicEnded);
      for (const track of input.tabTracks) track.addEventListener('ended', this.onTabEnded);
      this.input = input;
      const recorder = await SpeechRecorder.create(input.stream, loadVadSettings(), {
        onClip: (clip) => {
          let id = '';
          const draft = this.preview.take((late) => id && this.queue.showDraft(id, late));
          id = this.queue.enqueue(clip, draft);
        },
        onLevel: (level) => {
          this.lastFrameAt = performance.now();
          this.store.setMicLevel(level);
        },
        onSpeaking: (speaking) => {
          this.store.setSpeaking(speaking);
          if (speaking) this.preview.begin();
          else this.preview.pause();
        },
      });
      if (this.disposed) {
        // Left while speech detection was loading; dispose() already closed the input.
        await recorder.destroy();
        return;
      }
      this.recorder = recorder;
      await recorder.start();
      if (this.disposed) return; // dispose() destroyed the recorder
      this.lastFrameAt = performance.now();
      await this.wakeLock.acquire();
      if (this.disposed) {
        await this.wakeLock.release();
        return;
      }
      this.store.setSharingStopped(false);
      this.store.setSessionEngines(getEngineChoice());
      this.store.setRecorder('listening');
    } catch (err) {
      this.recorder = null;
      this.closeInput();
      if (this.disposed) return;
      if (err instanceof MicError && err.kind === 'cancelled') {
        // Closing the tab picker is a choice, not a failure.
        this.store.setRecorder('idle');
        return;
      }
      console.error('[recorder] start failed', err);
      this.store.setRecorder(
        'error',
        err instanceof MicError
          ? { kind: err.kind, message: err.message }
          : { kind: 'vad', message: 'Could not start speech detection.' },
      );
    } finally {
      this.busy = false;
    }
  }

  async pause() {
    if (!this.recorder || this.store.recorder !== 'listening') return;
    await this.recorder.pause();
    this.preview.stop();
    this.store.setSpeaking(false);
    this.store.setRecorder('paused');
    await this.wakeLock.release();
  }

  async resume() {
    if (!this.recorder) return this.start();
    if (this.inputEnded()) return this.restart();
    await this.recorder.start();
    this.lastFrameAt = performance.now();
    await this.wakeLock.acquire();
    this.store.setSessionEngines(getEngineChoice());
    this.store.setRecorder('listening');
  }

  async stop() {
    const recorder = this.recorder;
    this.recorder = null;
    await recorder?.destroy(); // submits speech in progress
    this.preview.stop();
    this.closeInput();
    this.store.setSpeaking(false);
    this.store.setRecorder('idle');
    await this.wakeLock.release();
  }

  async switchDevice(deviceId: string | undefined) {
    saveDeviceId(deviceId);
    if (this.recorder && this.store.recorder === 'listening') await this.restart();
  }

  /** Re-applies input settings (source, device, noise suppression) to a running recorder. */
  async applyMicSettings() {
    if (this.recorder && this.store.recorder === 'listening') await this.restart();
  }

  /** Speech detection settings apply live, without reopening the input. */
  applyVadSettings(settings: VadSettings) {
    this.rejoinEnabled = settings.rejoin;
    this.livePreviewEnabled = settings.livePreview;
    if (!settings.livePreview) this.store.setLiveDraft('');
    this.recorder?.updateSettings(settings);
  }

  dispose() {
    this.disposed = true;
    document.removeEventListener('visibilitychange', this.onVisibility);
    this.clearStallTimer();
    this.preview.stop();
    void this.recorder?.destroy();
    this.recorder = null;
    this.closeInput();
    this.queue.dispose();
    this.wakeLock.dispose();
  }

  private async restart() {
    const recorder = this.recorder;
    this.recorder = null;
    await recorder?.destroy();
    this.preview.stop();
    this.closeInput();
    await this.start();
  }

  private closeInput() {
    const input = this.input;
    this.input = null;
    if (!input) return;
    for (const track of input.micTracks) track.removeEventListener('ended', this.onMicEnded);
    for (const track of input.tabTracks) track.removeEventListener('ended', this.onTabEnded);
    input.dispose();
  }

  private clearStallTimer() {
    if (this.stallTimer) clearTimeout(this.stallTimer);
    this.stallTimer = null;
  }

  private inputEnded() {
    return !!this.input && (micEnded(this.input) || tabEnded(this.input));
  }

  /**
   * The user clicked "Stop sharing". Reopening would need a new share prompt (and a tap), so
   * pause instead of restarting; Resume asks to share again.
   */
  private async sharingStopped() {
    if (this.store.recorder !== 'listening') return;
    await this.pause();
    this.store.setSharingStopped(true);
  }

  private interrupted() {
    this.store.setInterrupted(true);
    void this.restart();
  }

  private onMicEnded = () => {
    // Usually the OS took the mic (phone call, locked screen). Restart once we're visible.
    if (this.store.recorder === 'listening' && document.visibilityState === 'visible') {
      this.interrupted();
    }
  };

  private onTabEnded = () => void this.sharingStopped();

  private onVisibility = () => {
    if (document.visibilityState !== 'visible' || this.store.recorder !== 'listening') return;
    if (this.input && tabEnded(this.input)) {
      void this.sharingStopped();
      return;
    }
    if (this.input && micEnded(this.input)) {
      this.interrupted();
      return;
    }
    const since = performance.now();
    this.clearStallTimer();
    this.stallTimer = setTimeout(() => {
      this.stallTimer = null;
      // Mobile browsers can silently stop delivering audio while hidden.
      if (this.store.recorder === 'listening' && this.lastFrameAt < since) this.interrupted();
    }, STALL_MS);
  };
}
