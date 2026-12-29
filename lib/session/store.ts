import { create } from 'zustand';
import { MODE_PRESETS } from '@/lib/pipeline/direction';
import { readJson, writeJson } from '@/lib/browser/storage';
import { ENGINE_TASKS, type EngineChoice } from '@/lib/engines/types';
import { saveLastSummaryOptions, type SummaryOptions } from '@/lib/summary-options';
import type { GlossaryEntry, Lang, Session, TranslationMode, Utterance } from '@/lib/types';

export type RecorderState = 'idle' | 'starting' | 'listening' | 'paused' | 'error';

/** Listening, about to, or paused. */
export const isRecording = ({ recorder }: { recorder: RecorderState }) =>
  recorder !== 'idle' && recorder !== 'error';

/**
 * Why the session isn't being saved on this device: storage couldn't be opened at all
 * (`unavailable`), or writes are failing and being retried (`failing`).
 */
export type SaveProblem = 'unavailable' | 'failing';

export interface SessionState {
  session: Session | null;
  /** Utterance ids in speech order (by seq). Components select one utterance each by id. */
  ids: string[];
  byId: Record<string, Utterance>;

  recorder: RecorderState;
  recorderError: { kind: string; message: string } | null;
  /** Wall-clock ms when the current listening stretch began; drives the elapsed timer. */
  listeningSince: number | null;
  /** Elapsed listening ms before the current stretch. */
  listenedMs: number;
  micLevel: number;
  speaking: boolean;
  /** Live draft of the line being spoken right now ('' when none). */
  liveDraft: string;
  interrupted: boolean;
  /** The user stopped sharing the tab whose audio we were transcribing. */
  sharingStopped: boolean;
  needsAccessToken: boolean;
  saveProblem: SaveProblem | null;

  // Session
  startSession: (id: string) => void;
  /** Loads a saved session (Phase 3); in-flight utterances must already be recovered. */
  hydrateSession: (session: Session, utterances: Utterance[]) => void;
  setTitle: (title: string) => void;
  setMode: (mode: TranslationMode) => void;
  setGlossary: (glossary: GlossaryEntry[], meetingContext?: string) => void;
  /** `outdated`: a line it was written from has changed meanwhile. */
  setSummary: (summary: string | undefined, summaryLang?: Lang, outdated?: boolean) => void;
  /** Also remembered on this device, for sessions that have no choice of their own. */
  setSummaryOptions: (options: SummaryOptions) => void;
  setSessionEngines: (engines: EngineChoice) => void;

  // Utterances. Every change goes through these, so it can later be persisted (Phase 3)
  // and relayed to share viewers (Phase 5).
  addUtterance: (u: Utterance) => void;
  patchUtterance: (id: string, patch: Partial<Utterance>) => void;
  appendTranslation: (id: string, delta: string) => void;
  /** A correction by hand: also marks an existing summary as outdated. */
  editLine: (
    id: string,
    patch: Pick<Utterance, 'sourceText'> & Partial<Pick<Utterance, 'sourceLang' | 'targetLang'>>,
  ) => void;

  // Recorder
  setRecorder: (state: RecorderState, error?: { kind: string; message: string } | null) => void;
  setMicLevel: (level: number) => void;
  setSpeaking: (speaking: boolean) => void;
  setLiveDraft: (text: string) => void;
  setInterrupted: (interrupted: boolean) => void;
  setSharingStopped: (stopped: boolean) => void;
  setNeedsAccessToken: (needs: boolean) => void;
  setSaveProblem: (problem: SaveProblem | null) => void;
}

/** Remembered across sessions on this device: the last glossary pre-fills new sessions. */
const LAST_GLOSSARY_KEY = 'nunchi.lastGlossary';

type LastGlossary = Pick<Session, 'glossary' | 'meetingContext'>;

function loadLastGlossary(): LastGlossary {
  return readJson(LAST_GLOSSARY_KEY, (raw) =>
    raw && Array.isArray((raw as LastGlossary).glossary) ? (raw as LastGlossary) : { glossary: [] },
  );
}

function saveLastGlossary(value: LastGlossary) {
  writeJson(LAST_GLOSSARY_KEY, value);
}

export function defaultTitle(date = new Date()): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}${m}${d} Meeting`;
}

/** Listening time so far, including the current stretch. */
export function elapsedMs(
  s: Pick<SessionState, 'listenedMs' | 'listeningSince'>,
  now = Date.now(),
): number {
  return s.listenedMs + (s.listeningSince !== null ? Math.max(0, now - s.listeningSince) : 0);
}

const RESET_RECORDER = {
  recorder: 'idle',
  recorderError: null,
  listeningSince: null,
  micLevel: 0,
  speaking: false,
  liveDraft: '',
  interrupted: false,
  sharingStopped: false,
} as const;

export const useSessionStore = create<SessionState>()((set, get) => ({
  session: null,
  ids: [],
  byId: {},
  recorder: 'idle',
  recorderError: null,
  listeningSince: null,
  listenedMs: 0,
  micLevel: 0,
  speaking: false,
  liveDraft: '',
  interrupted: false,
  sharingStopped: false,
  needsAccessToken: false,
  saveProblem: null,

  startSession: (id) => {
    if (get().session?.id === id) return;
    set({
      session: {
        id,
        title: defaultTitle(),
        createdAt: Date.now(),
        mode: MODE_PRESETS[0].mode,
        ...loadLastGlossary(),
      },
      ids: [],
      byId: {},
      listenedMs: 0,
      saveProblem: null,
      ...RESET_RECORDER,
    });
  },

  hydrateSession: (session, utterances) => {
    const sorted = [...utterances].sort((a, b) => a.seq - b.seq);
    set({
      session,
      ids: sorted.map((u) => u.id),
      byId: Object.fromEntries(sorted.map((u) => [u.id, u])),
      listenedMs: session.durationMs ?? 0,
      saveProblem: null,
      ...RESET_RECORDER,
    });
  },

  setTitle: (title) => set((s) => (s.session ? { session: { ...s.session, title } } : {})),
  setMode: (mode) => set((s) => (s.session ? { session: { ...s.session, mode } } : {})),
  setGlossary: (glossary, meetingContext) => {
    saveLastGlossary({ glossary, meetingContext });
    set((s) => (s.session ? { session: { ...s.session, glossary, meetingContext } } : {}));
  },

  setSummary: (summary, summaryLang, outdated) =>
    set((s) =>
      s.session
        ? {
            session: {
              ...s.session,
              summary,
              summaryLang: summaryLang ?? s.session.summaryLang,
              summaryOutdated: outdated || undefined,
            },
          }
        : {},
    ),

  setSummaryOptions: (summaryOptions) => {
    saveLastSummaryOptions(summaryOptions);
    set((s) => (s.session ? { session: { ...s.session, summaryOptions } } : {}));
  },

  setSessionEngines: (engines) =>
    set((s) => {
      if (!s.session) return {};
      const current = s.session.engines;
      // Unchanged: keep the session object, so nothing is saved again.
      if (current && ENGINE_TASKS.every((t) => current[t] === engines[t])) return {};
      const usedDevice =
        s.session.usedDevice ||
        ENGINE_TASKS.some((t) => current?.[t] === 'device' || engines[t] === 'device');
      return {
        session: { ...s.session, engines: { ...engines }, ...(usedDevice && { usedDevice }) },
      };
    }),

  addUtterance: (u) =>
    set((s) => {
      if (s.byId[u.id]) return {};
      const ids = [...s.ids];
      // Clips arrive in seq order, so this is almost always a push.
      let i = ids.length;
      while (i > 0 && s.byId[ids[i - 1]].seq > u.seq) i--;
      ids.splice(i, 0, u.id);
      return { ids, byId: { ...s.byId, [u.id]: u } };
    }),

  patchUtterance: (id, patch) =>
    set((s) => {
      const current = s.byId[id];
      if (!current) return {};
      return { byId: { ...s.byId, [id]: { ...current, ...patch } } };
    }),

  appendTranslation: (id, delta) =>
    set((s) => {
      const current = s.byId[id];
      if (!current) return {};
      return {
        byId: { ...s.byId, [id]: { ...current, translation: (current.translation ?? '') + delta } },
      };
    }),

  editLine: (id, patch) =>
    set((s) => {
      const current = s.byId[id];
      if (!current) return {};
      return {
        byId: { ...s.byId, [id]: { ...current, ...patch, editedAt: Date.now() } },
        ...(s.session?.summary && { session: { ...s.session, summaryOutdated: true } }),
      };
    }),

  setRecorder: (recorder, error = null) =>
    set((s) => {
      const now = Date.now();
      const wasListening = s.recorder === 'listening' && s.listeningSince !== null;
      const listenedMs =
        wasListening && recorder !== 'listening'
          ? s.listenedMs + (now - s.listeningSince!)
          : s.listenedMs;
      const listeningSince =
        recorder === 'listening' ? (wasListening ? s.listeningSince : now) : null;
      const stopped =
        recorder === 'idle' && (s.recorder === 'listening' || s.recorder === 'paused');
      const session = stopped && s.session ? { ...s.session, endedAt: now } : s.session;
      return { recorder, recorderError: error, listenedMs, listeningSince, session };
    }),
  setMicLevel: (micLevel) => {
    // Avoid re-rendering the meter for imperceptible changes.
    if (Math.abs(get().micLevel - micLevel) > 0.02) set({ micLevel });
  },
  setSpeaking: (speaking) => set({ speaking }),
  setLiveDraft: (liveDraft) => {
    if (get().liveDraft !== liveDraft) set({ liveDraft });
  },
  setInterrupted: (interrupted) => set({ interrupted }),
  setSharingStopped: (sharingStopped) => set({ sharingStopped }),
  setNeedsAccessToken: (needsAccessToken) => set({ needsAccessToken }),
  setSaveProblem: (saveProblem) => {
    if (get().saveProblem !== saveProblem) set({ saveProblem });
  },
}));

/** Non-React access for the pipeline. */
export const sessionStore = useSessionStore;
