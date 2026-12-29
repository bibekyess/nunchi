'use client';

import { ArrowDown, Mic } from 'lucide-react';
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { SUPPORTED_LANGS } from '@/lib/languages';
import { modeLangs } from '@/lib/pipeline/direction';
import type { TranslationMode } from '@/lib/types';
import { selectColumns, useDisplayStore } from '@/lib/display/store';
import { useSessionStore } from '@/lib/session/store';
import { LangFlag } from '../LangFlag';
import { startOrResume, useController } from '../session/controller-context';
import { cx } from '../ui';
import { DraftText } from './DraftText';
import { LINE_KEYS_ID, UtteranceBlock } from './UtteranceBlock';

/** Within this many px of the bottom counts as "at the bottom". */
const STICK_THRESHOLD = 80;

/** `empty` replaces the start-listening prompt while there are no lines (the live viewer). */
export function TranscriptList({ empty }: { empty?: ReactNode }) {
  const ids = useSessionStore((s) => s.ids);
  const visibleCount = useSessionStore(
    (s) => s.ids.filter((id) => s.byId[id].status !== 'skipped').length,
  );
  // Any text change (streaming translation) should keep us pinned to the bottom.
  const lastText = useSessionStore((s) => {
    const last = s.ids.at(-1);
    const u = last ? s.byId[last] : undefined;
    return u ? `${u.status}:${u.draft?.length ?? 0}:${u.translation?.length ?? 0}` : '';
  });
  // The words of the line being spoken right now, before the pause that ends it.
  const liveDraft = useSessionStore((s) => (s.speaking ? s.liveDraft : ''));
  const textSize = useDisplayStore((s) => s.textSize);
  const columns = useDisplayStore(selectColumns);

  // Lines already there on mount (a reopened session) appear at once; only new ones animate.
  const [initialIds] = useState(() => new Set(ids));

  const scroller = useRef<HTMLDivElement>(null);
  const [following, setFollowing] = useState(true);
  const followingRef = useRef(true);

  const scrollToBottom = useCallback((smooth = false) => {
    const el = scroller.current;
    if (el) el.scrollTo({ top: el.scrollHeight, behavior: smooth ? 'smooth' : 'auto' });
  }, []);

  /** Works out from the scroll position whether we are at the bottom. */
  const updateFollowing = useCallback(() => {
    const el = scroller.current;
    if (!el) return;
    const atBottom = el.scrollHeight - el.scrollTop - el.clientHeight < STICK_THRESHOLD;
    followingRef.current = atBottom;
    setFollowing(atBottom);
  }, []);

  /** The open editor the user left behind with "Latest". */
  const leftEditor = useRef<Element | null>(null);

  /**
   * Stays at the bottom, unless a line is being edited: scrolling would push it away. The lines
   * arriving below then count as scrolled away from, so "Latest" shows, and tapping it wins.
   */
  const follow = useCallback(() => {
    if (!followingRef.current) return;
    const editor = scroller.current?.querySelector('[data-editing]');
    if (editor && editor !== leftEditor.current) updateFollowing();
    else scrollToBottom();
  }, [scrollToBottom, updateFollowing]);

  useLayoutEffect(() => {
    follow();
  }, [ids.length, lastText, liveDraft, textSize, columns, follow]);

  // Keep following when the scroller's content box resizes: the viewport (mobile keyboard,
  // rotation) or --top-inset growing as a banner appears (more padding, smaller content box).
  useEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const ro = new ResizeObserver(() => {
      follow();
      // The keyboard opened over the line being edited.
      el.querySelector('[data-editing]:focus-within')?.scrollIntoView({ block: 'nearest' });
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [follow]);

  return (
    <div className="relative min-h-0 flex-1">
      <p id={LINE_KEYS_ID} hidden>
        Enter shows the actions. The up and down arrows move between lines.
      </p>
      {/* Padded by the floating chrome's height, so lines scroll under the glass. */}
      <div
        ref={scroller}
        onScroll={updateFollowing}
        className="h-full overflow-y-auto overscroll-contain px-2 scroll-pt-[var(--top-inset)] scroll-pb-[var(--bottom-inset)] pt-[var(--top-inset)] pb-[var(--bottom-inset)] md:px-3"
        aria-live="polite"
        aria-relevant="additions"
        data-size={textSize}
        data-layout={columns ? 'columns' : 'stacked'}
      >
        {visibleCount === 0 && !liveDraft ? (
          (empty ?? <EmptyState />)
        ) : (
          <div
            className={cx(
              'mx-auto flex max-w-3xl flex-col gap-0.5 pt-2',
              columns && 'md:max-w-5xl',
            )}
          >
            {columns && <ColumnHeaders />}
            {ids.map((id) => (
              <UtteranceBlock key={id} id={id} animate={!initialIds.has(id)} />
            ))}
            {liveDraft && <LiveLine text={liveDraft} />}
          </div>
        )}
      </div>
      <button
        type="button"
        onClick={() => {
          leftEditor.current = scroller.current?.querySelector('[data-editing]') ?? null;
          followingRef.current = true;
          setFollowing(true);
          scrollToBottom(true);
        }}
        className={cx(
          'glass absolute bottom-[calc(var(--bottom-inset)-0.25rem)] left-1/2 z-10 inline-flex min-h-11 -translate-x-1/2 items-center gap-1.5 rounded-full pr-4 pl-3 text-sm font-medium text-ink transition-[opacity,transform,visibility,background-color] duration-200 ease-out hover:bg-glass-strong active:scale-95',
          // Hidden with visibility (after the fade), which also drops it from focus and a11y.
          following ? 'invisible translate-y-2 opacity-0' : 'visible translate-y-0 opacity-100',
        )}
        aria-label="Jump to latest"
      >
        <ArrowDown className="h-4 w-4" aria-hidden />
        Latest
      </button>
    </div>
  );
}

/** The line being spoken, drafted live. Its row replaces it in place when the speaker pauses. */
function LiveLine({ text }: { text: string }) {
  const single = useDisplayStore((s) => s.view !== 'all');
  return (
    <div className="animate-fade-in rounded-2xl px-3 py-3" data-status="live">
      <DraftText text={text} className={single ? 'translation-text' : 'source-text'} />
    </div>
  );
}

/**
 * Column titles for the side-by-side layout (wide screens only). Sticky offsets count from
 * the scroller's padding edge, which already clears the top bar (--top-inset).
 */
function ColumnHeaders() {
  const mode = useSessionStore((s) => s.session?.mode);
  if (!mode) return null;
  return (
    <div className="sticky top-0 z-[1] mb-1 hidden grid-cols-2 gap-6 rounded-2xl border border-line bg-surface px-3 py-2 text-sm font-medium text-ink-muted shadow-sm md:grid">
      {modeLangs(mode).map((l) => (
        <span key={l} className="flex items-center gap-2">
          <LangFlag lang={l} />
          {SUPPORTED_LANGS[l].nativeName}
        </span>
      ))}
    </div>
  );
}

/** Bar heights for the listening waveform (they also read well when motion is reduced). */
const WAVE = [0.45, 0.8, 1, 0.65, 0.9, 0.5, 0.7];

/** "Korean is translated to English and English to Korean." for the current mode. */
function directionSentence(mode: TranslationMode | undefined): string {
  if (!mode) return '';
  const [a, b] = modeLangs(mode).map((l) => SUPPORTED_LANGS[l].name);
  return mode.source === 'auto'
    ? `${a} is translated to ${b} and ${b} to ${a}.`
    : `${a} is translated to ${b}.`;
}

function EmptyState() {
  const controller = useController();
  const recorder = useSessionStore((s) => s.recorder);
  const mode = useSessionStore((s) => s.session?.mode);
  const recording = recorder === 'listening';
  const paused = recorder === 'paused';
  return (
    <div className="flex h-full animate-fade-in flex-col items-center justify-center px-6 text-center">
      {recording ? (
        <>
          <div aria-hidden className="mb-6 flex h-20 items-center gap-1.5">
            {WAVE.map((h, i) => (
              <span
                key={i}
                className="w-1.5 animate-wave rounded-full bg-accent/70"
                style={{ height: `${h * 3.5}rem`, animationDelay: `${i * -0.17}s` }}
              />
            ))}
          </div>
          <p className="text-lg font-semibold tracking-tight text-ink">Listening…</p>
          <p className="mt-1.5 max-w-xs text-sm text-ink-muted">
            Each sentence appears here a moment after the speaker pauses.
          </p>
        </>
      ) : (
        <>
          {/* Same action as the dock's mic button, since the copy below sends people here first.
              A pointer shortcut only: keyboard and screen readers get the dock button alone, so
              there are never two "Start listening" buttons. */}
          <button
            type="button"
            onClick={() => startOrResume(controller, recorder)}
            disabled={recorder === 'starting'}
            aria-hidden
            tabIndex={-1}
            data-testid="empty-state-mic"
            className="relative mb-6 flex h-24 w-24 items-center justify-center rounded-full transition-transform duration-200 ease-out enabled:cursor-pointer enabled:hover:scale-105 enabled:active:scale-95 disabled:opacity-60"
          >
            <span className="absolute inset-0 animate-breathe rounded-full bg-lavender" />
            <span className="absolute inset-3 rounded-full bg-lavender-strong" />
            <Mic className="relative h-8 w-8 text-accent-ink" strokeWidth={1.75} aria-hidden />
          </button>
          <p className="text-lg font-semibold tracking-tight text-ink">
            {paused ? 'Tap the microphone to resume' : 'Tap the microphone to start'}
          </p>
          <p className="mt-1.5 max-w-xs text-sm text-ink-muted">
            Place the phone where it can hear the room. {directionSentence(mode)}
          </p>
        </>
      )}
    </div>
  );
}
