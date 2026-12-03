'use client';

import { useEffect, useRef, useState } from 'react';
import { SPLIT_KEY_STEP, clampSplit, splitFromPointer, type SplitLimits } from '@/lib/split-pane';

// Dragbar avdelare mellan två ytor som står bredvid varandra (§ 64.6). Medan
// man drar skrivs bredden direkt som en CSS-variabel på ytan (ingen omritning
// av innehållet per pekarrörelse); värdet lämnas till `onCommit` när man
// släpper. Tangentbord: pil vänster/höger, Home/End. Dubbelklick återställer
// standardbredden (`onCommit(null)`).

interface Props {
  /** Ytan som delas — bär CSS-variabeln `cssVar` (den första ytans bredd). */
  containerRef: React.RefObject<HTMLElement | null>;
  cssVar: string;
  /** Sparad andel (0–1) för den första ytan; null = standardbredden. */
  value: number | null;
  limits: SplitLimits;
  onCommit: (fraction: number | null) => void;
  label: string;
  className?: string;
}

export function SplitHandle({ containerRef, cssVar, value, limits, onCommit, label, className = '' }: Props) {
  const ref = useRef<HTMLDivElement>(null);
  const [dragging, setDragging] = useState(false);
  const [now, setNow] = useState<number | null>(null);
  const live = useRef<number | null>(null);

  /** Var avdelaren står just nu, mätt i sidan (gäller även standardbredden). */
  const measure = (): { fraction: number; total: number } | null => {
    const box = containerRef.current?.getBoundingClientRect();
    const own = ref.current?.getBoundingClientRect();
    if (!box || !own || !(box.width > 0)) return null;
    return { fraction: (own.left + own.width / 2 - box.left) / box.width, total: box.width };
  };

  // Efter att ytan ritats (förälderns ref finns först då) och när bredden ändras.
  useEffect(() => {
    const m = measure();
    if (m) setNow(Math.round(m.fraction * 100));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value]);

  const preview = (fraction: number) => {
    live.current = fraction;
    containerRef.current?.style.setProperty(cssVar, `${(fraction * 100).toFixed(3)}%`);
  };

  function stop(e: React.PointerEvent<HTMLDivElement>) {
    if (!dragging) return;
    setDragging(false);
    if (e.currentTarget.hasPointerCapture(e.pointerId)) e.currentTarget.releasePointerCapture(e.pointerId);
    document.body.style.removeProperty('cursor');
    document.body.style.removeProperty('user-select');
    // Ett klick utan rörelse ändrar ingenting.
    if (live.current !== null) onCommit(live.current);
  }

  return (
    <div
      ref={ref}
      role="separator"
      aria-orientation="vertical"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={now ?? undefined}
      tabIndex={0}
      title="Dra för att ändra bredden — dubbelklicka för att återställa"
      data-dragging={dragging ? 'true' : undefined}
      className={`mx-split-handle ${className}`}
      onPointerDown={(e) => {
        if (e.button !== 0) return;
        e.preventDefault();
        e.currentTarget.setPointerCapture(e.pointerId);
        e.currentTarget.focus();
        live.current = null;
        setDragging(true);
        document.body.style.cursor = 'col-resize';
        document.body.style.userSelect = 'none';
      }}
      onPointerMove={(e) => {
        if (!dragging) return;
        const box = containerRef.current?.getBoundingClientRect();
        if (!box) return;
        preview(splitFromPointer(e.clientX - box.left, box.width, limits));
      }}
      onPointerUp={stop}
      onPointerCancel={stop}
      onDoubleClick={() => onCommit(null)}
      onKeyDown={(e) => {
        const m = measure();
        if (!m) return;
        let next: number | null = null;
        if (e.key === 'ArrowLeft') next = m.fraction - SPLIT_KEY_STEP;
        else if (e.key === 'ArrowRight') next = m.fraction + SPLIT_KEY_STEP;
        else if (e.key === 'Home') next = 0;
        else if (e.key === 'End') next = 1;
        if (next === null) return;
        e.preventDefault();
        const clamped = clampSplit(next, m.total, limits);
        preview(clamped);
        onCommit(clamped);
      }}
    />
  );
}
