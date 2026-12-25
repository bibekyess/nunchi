'use client';

import { useLayoutEffect, useRef, type ReactNode } from 'react';
import { selectColumns, useDisplayStore } from '@/lib/display/store';
import { cx } from '../ui';

/**
 * Content runs edge to edge and scrolls under the floating chrome: a glass top bar (`top`) and
 * whatever `children` float at the bottom. Panels pad by --top-inset (measured here, so banners
 * push content down) and --bottom-inset (`className` sets it to the bottom chrome's height).
 * Shared by the session page and the live viewer.
 */
export function SessionFrame({
  top,
  children,
  className,
}: {
  top: ReactNode;
  children: ReactNode;
  className: string;
}) {
  const columns = useDisplayStore(selectColumns);
  const root = useRef<HTMLDivElement>(null);
  const bar = useRef<HTMLDivElement>(null);

  // Written straight to a CSS variable, so a resize never re-renders the transcript.
  useLayoutEffect(() => {
    const el = bar.current;
    if (!el) return;
    const ro = new ResizeObserver(() =>
      root.current?.style.setProperty('--top-inset', `${el.offsetHeight}px`),
    );
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  return (
    <div ref={root} className={cx('relative h-dvh overflow-hidden [--top-inset:10rem]', className)}>
      <div
        ref={bar}
        className="glass-bar absolute inset-x-0 top-0 z-20 pt-[env(safe-area-inset-top)]"
      >
        <div className={cx('mx-auto w-full max-w-3xl px-2 md:px-3', columns && 'md:max-w-5xl')}>
          {top}
        </div>
      </div>
      {children}
    </div>
  );
}
