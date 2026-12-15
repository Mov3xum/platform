'use client';

import { useId, useMemo, useState, type KeyboardEvent, type PointerEvent } from 'react';
import { cumulative, niceScale, type TrendBucket } from '@platform/shared';
import { fmtInt, smoothPath, useContainerWidth, type Pt } from './chart-utils';

/**
 * Trenddiagrammet på Översikt (CLAUDE.md § 37.7): periodens värden som en
 * linje med tonad yta, perioden före som en grå jämförelselinje. Hårkors och
 * avläsning följer pekaren (och piltangenterna när diagrammet har fokus) —
 * man siktar på ett datum, aldrig på en linje. Varje värde finns även i
 * tabellvyn (`TrendTable`), så avläsningen är ett tillägg, inte enda vägen.
 *
 * Färger kommer ur tokens (brand för perioden, `--color-chart-context` för
 * jämförelsen) så mörkt läge följer med. Text bär aldrig seriens färg.
 */

export type TrendMode = 'period' | 'cumulative';

const H = 320;
const PAD = { top: 16, right: 16, bottom: 30, left: 40 };

export function TrendChart({
  buckets,
  mode,
  unit,
  currentLabel,
  previousLabel
}: {
  buckets: readonly TrendBucket[];
  mode: TrendMode;
  /** Vad som räknas, i plural ("leads", "fasbyten"). */
  unit: string;
  currentLabel: string;
  previousLabel: string;
}) {
  const { ref, width } = useContainerWidth<HTMLDivElement>(820);
  const [hover, setHover] = useState<number | null>(null);
  const gid = useId().replace(/:/g, '');

  const W = Math.max(300, width);
  const plotW = W - PAD.left - PAD.right;
  const plotH = H - PAD.top - PAD.bottom;
  const n = buckets.length;

  const { cur, prev, scale } = useMemo(() => {
    const rawCur = buckets.map((b) => b.value);
    const rawPrev = buckets.map((b) => b.previous);
    const c = mode === 'cumulative' ? cumulative(rawCur) : rawCur;
    const p = mode === 'cumulative' ? cumulative(rawPrev) : rawPrev;
    return { cur: c, prev: p, scale: niceScale(Math.max(1, ...c, ...p)) };
  }, [buckets, mode]);

  if (n === 0) return <div ref={ref} style={{ height: H }} />;

  const xAt = (i: number) => PAD.left + (n === 1 ? plotW / 2 : (i / (n - 1)) * plotW);
  const yAt = (v: number) => PAD.top + plotH - (v / scale.top) * plotH;
  const curPts: Pt[] = cur.map((v, i) => ({ x: xAt(i), y: yAt(v) }));
  const prevPts: Pt[] = prev.map((v, i) => ({ x: xAt(i), y: yAt(v) }));

  // En påbörjad månad sist ritas streckad: värdet gäller "hittills".
  const partialLast = mode === 'period' && n > 1 && buckets[n - 1].partial;
  const solidPts = partialLast ? curPts.slice(0, -1) : curPts;
  const linePath = smoothPath(solidPts);
  const areaPath =
    solidPts.length > 1
      ? `${linePath} L${solidPts[solidPts.length - 1].x} ${PAD.top + plotH} L${solidPts[0].x} ${PAD.top + plotH} Z`
      : '';
  const prevPath = smoothPath(prevPts);
  const last = curPts[n - 1];

  // Glesa x-etiketter: så många som får plats utan att krocka.
  const maxLabels = Math.max(2, Math.floor(plotW / 64));
  const every = Math.max(1, Math.ceil(n / maxLabels));
  const showLabel = (i: number) => (n - 1 - i) % every === 0;

  const hasData = cur.some((v) => v > 0) || prev.some((v) => v > 0);
  const active = hover !== null && hover >= 0 && hover < n ? hover : null;

  const onMove = (e: PointerEvent<SVGRectElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const rel = (e.clientX - rect.left) / Math.max(1, rect.width);
    setHover(Math.min(n - 1, Math.max(0, Math.round(rel * (n - 1)))));
  };
  const onKey = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
      e.preventDefault();
      const d = e.key === 'ArrowRight' ? 1 : -1;
      setHover((h) => Math.min(n - 1, Math.max(0, (h ?? n - 1) + d)));
    } else if (e.key === 'Home') {
      e.preventDefault();
      setHover(0);
    } else if (e.key === 'End') {
      e.preventDefault();
      setHover(n - 1);
    } else if (e.key === 'Escape') {
      setHover(null);
    }
  };

  const tipLeft = active !== null ? Math.min(Math.max(xAt(active), 96), W - 96) : 0;
  const b = active !== null ? buckets[active] : null;

  return (
    <div
      ref={ref}
      className="relative select-none rounded-xl outline-none focus-visible:ring-2 focus-visible:ring-movexum-pastell-lila dark:focus-visible:ring-movexum-morklila"
      tabIndex={0}
      role="group"
      aria-label={`Diagram: ${unit} över tid. Använd piltangenterna för att läsa av en punkt, eller visa som tabell.`}
      onKeyDown={onKey}
      onFocus={() => setHover((h) => h ?? n - 1)}
      onBlur={() => setHover(null)}
    >
      <svg width={W} height={H} viewBox={`0 0 ${W} ${H}`} className="block overflow-visible" aria-hidden>
        <defs>
          <linearGradient id={`trend-${gid}`} x1="0" x2="0" y1="0" y2="1">
            <stop offset="0%" stopColor="var(--color-brand)" stopOpacity="0.2" />
            <stop offset="100%" stopColor="var(--color-brand)" stopOpacity="0" />
          </linearGradient>
        </defs>

        {/* Rutnät + y-axel */}
        {scale.ticks.map((t) => (
          <g key={t}>
            <line x1={PAD.left} x2={W - PAD.right} y1={yAt(t)} y2={yAt(t)} stroke="var(--color-chart-grid)" strokeWidth={1} />
            <text
              x={PAD.left - 10}
              y={yAt(t) + 3.5}
              textAnchor="end"
              fontSize={10.5}
              fill="var(--color-foreground-subtle)"
              style={{ fontVariantNumeric: 'tabular-nums' }}
            >
              {fmtInt(t)}
            </text>
          </g>
        ))}

        {/* X-etiketter */}
        {buckets.map((bk, i) =>
          showLabel(i) ? (
            <text
              key={bk.from}
              x={xAt(i)}
              y={H - 8}
              textAnchor={i === n - 1 ? 'end' : i === 0 ? 'start' : 'middle'}
              fontSize={10.5}
              fill={active === i ? 'var(--color-foreground)' : 'var(--color-foreground-subtle)'}
              style={{ fontVariantNumeric: 'tabular-nums' }}
            >
              {bk.label}
            </text>
          ) : null
        )}

        {/* Perioden före — jämförelse i neutral ton */}
        {hasData && <path d={prevPath} fill="none" stroke="var(--color-chart-context)" strokeWidth={1.5} strokeLinecap="round" strokeLinejoin="round" />}

        {/* Perioden */}
        {hasData && areaPath && <path key={`a-${mode}-${n}`} d={areaPath} fill={`url(#trend-${gid})`} className="mx-dash-fade" />}
        {hasData && (
          <path
            key={`l-${mode}-${n}`}
            d={linePath}
            fill="none"
            stroke="var(--color-brand)"
            strokeWidth={2}
            strokeLinecap="round"
            strokeLinejoin="round"
            pathLength={1}
            className="mx-dash-draw"
          />
        )}
        {hasData && partialLast && (
          <line
            x1={curPts[n - 2].x}
            y1={curPts[n - 2].y}
            x2={last.x}
            y2={last.y}
            stroke="var(--color-brand)"
            strokeWidth={2}
            strokeDasharray="2 5"
            strokeLinecap="round"
          />
        )}
        {hasData && (
          <circle
            cx={last.x}
            cy={last.y}
            r={4.5}
            fill={partialLast ? 'var(--color-surface)' : 'var(--color-brand)'}
            stroke={partialLast ? 'var(--color-brand)' : 'var(--color-surface)'}
            strokeWidth={2}
          />
        )}

        {/* Hårkors */}
        {active !== null && (
          <g pointerEvents="none">
            <line
              x1={xAt(active)}
              x2={xAt(active)}
              y1={PAD.top}
              y2={PAD.top + plotH}
              stroke="var(--color-foreground-subtle)"
              strokeWidth={1}
            />
            <circle cx={prevPts[active].x} cy={prevPts[active].y} r={4} fill="var(--color-chart-context)" stroke="var(--color-surface)" strokeWidth={2} />
            <circle cx={curPts[active].x} cy={curPts[active].y} r={5} fill="var(--color-brand)" stroke="var(--color-surface)" strokeWidth={2} />
          </g>
        )}

        {/* Träffyta: hela ritytan */}
        <rect
          x={PAD.left}
          y={PAD.top}
          width={plotW}
          height={plotH + 6}
          fill="transparent"
          style={{ touchAction: 'pan-y' }}
          onPointerMove={onMove}
          onPointerDown={onMove}
          onPointerLeave={() => setHover(null)}
        />
      </svg>

      {!hasData && (
        <p className="pointer-events-none absolute inset-x-0 top-[42%] text-center text-[12.5px] text-foreground-subtle">
          Inga {unit} i perioden eller perioden före.
        </p>
      )}

      {b && active !== null && (
        <div
          role="status"
          className="pointer-events-none absolute z-10 w-[184px] -translate-x-1/2 rounded-xl border border-default bg-surface-elevated px-3 py-2.5 shadow-lg shadow-movexum-svart/10"
          style={{ left: tipLeft, top: 0 }}
        >
          <div className="text-[10.5px] font-semibold uppercase tracking-[0.1em] text-foreground-subtle">
            {mode === 'cumulative' ? `t.o.m. ${b.longLabel}` : b.longLabel}
            {b.partial && mode === 'period' ? ' · hittills' : ''}
          </div>
          <div className="mt-1.5 flex items-center justify-between gap-3">
            <span className="flex min-w-0 items-center gap-1.5 text-[11.5px] text-foreground-muted">
              <span aria-hidden className="h-[2px] w-3 shrink-0 rounded-full bg-brand" />
              <span className="truncate">{currentLabel}</span>
            </span>
            <span className="mx-tnum font-heading text-[15px] font-semibold text-foreground">{fmtInt(cur[active])}</span>
          </div>
          <div className="mt-0.5 flex items-center justify-between gap-3">
            <span className="flex min-w-0 items-center gap-1.5 text-[11.5px] text-foreground-muted">
              <span aria-hidden className="h-[2px] w-3 shrink-0 rounded-full" style={{ background: 'var(--color-chart-context)' }} />
              <span className="truncate">{previousLabel}</span>
            </span>
            <span className="mx-tnum text-[13px] font-semibold text-foreground-muted">{fmtInt(prev[active])}</span>
          </div>
        </div>
      )}
    </div>
  );
}

/** Tabellvyn — samma värden som diagrammet, läsbara utan pekare. */
export function TrendTable({
  buckets,
  mode,
  unit,
  currentLabel,
  previousLabel
}: {
  buckets: readonly TrendBucket[];
  mode: TrendMode;
  unit: string;
  currentLabel: string;
  previousLabel: string;
}) {
  const cur = mode === 'cumulative' ? cumulative(buckets.map((b) => b.value)) : buckets.map((b) => b.value);
  const prev = mode === 'cumulative' ? cumulative(buckets.map((b) => b.previous)) : buckets.map((b) => b.previous);
  return (
    <div className="max-h-[320px] overflow-y-auto rounded-xl border border-default">
      <table className="w-full text-left text-[12.5px]">
        <caption className="sr-only">
          {unit} {mode === 'cumulative' ? 'ackumulerat' : 'per period'}
        </caption>
        <thead className="sticky top-0 bg-canvas-subtle text-[10.5px] uppercase tracking-[0.1em] text-foreground-subtle">
          <tr>
            <th scope="col" className="px-3 py-2 font-semibold">
              Period
            </th>
            <th scope="col" className="px-3 py-2 text-right font-semibold">
              {currentLabel}
            </th>
            <th scope="col" className="px-3 py-2 text-right font-semibold">
              {previousLabel}
            </th>
          </tr>
        </thead>
        <tbody className="divide-y divide-default">
          {buckets.map((b, i) => (
            <tr key={b.from}>
              <th scope="row" className="px-3 py-1.5 font-medium text-foreground">
                {b.longLabel}
                {b.partial ? <span className="text-foreground-subtle"> · hittills</span> : null}
              </th>
              <td className="mx-tnum px-3 py-1.5 text-right font-semibold text-foreground">{fmtInt(cur[i])}</td>
              <td className="mx-tnum px-3 py-1.5 text-right text-foreground-muted">{fmtInt(prev[i])}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** Gnistlinje för ett nyckeltal: neutral linje, sista punkten i brand. */
export function Sparkline({ values, width = 84, height = 30 }: { values: readonly number[]; width?: number; height?: number }) {
  if (values.length < 2) return null;
  const max = Math.max(1, ...values);
  const pts: Pt[] = values.map((v, i) => ({
    x: 3 + (i / (values.length - 1)) * (width - 6),
    y: height - 4 - (v / max) * (height - 8)
  }));
  const last = pts[pts.length - 1];
  return (
    <svg width={width} height={height} aria-hidden className="shrink-0 overflow-visible">
      <path d={smoothPath(pts)} fill="none" stroke="var(--color-chart-context)" strokeWidth={1.5} strokeLinecap="round" strokeLinejoin="round" />
      <circle cx={last.x} cy={last.y} r={3.5} fill="var(--color-brand)" stroke="var(--color-surface)" strokeWidth={2} />
    </svg>
  );
}
