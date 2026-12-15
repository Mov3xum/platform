'use client';

import { useState } from 'react';
import { useMemo } from 'react';
import { buildPulseGrid, type DailySeries, type PulseCell, type PulseGrid } from '@platform/shared';
import { Panel } from './Panel';
import { fmtInt, useContainerWidth } from './chart-utils';

/**
 * Pulskartan (CLAUDE.md § 37.7): aktivitet kring bolagen per dag — en ruta
 * per dag, måndag överst, innevarande vecka längst till höger. Så många
 * veckor som ryms visas (ett år på bred skärm, färre på en telefon) och
 * rubrik och summor gäller just de veckorna. EN nyans i fyra steg (mer =
 * starkare) relativt toppdagen. Dagen under pekaren läses av under kartan.
 */

const LEVEL_MIX = [0, 22, 45, 70, 100];
const DAY_LABELS = ['mån', '', 'ons', '', 'fre', '', ''];

function levelFill(level: number): string {
  if (level <= 0) return 'var(--color-canvas-muted)';
  return `color-mix(in srgb, var(--color-brand) ${LEVEL_MIX[level]}%, var(--color-surface))`;
}

const LABEL_W = 30;
const GAP = 3;
const MIN_CELL = 11;
const MAX_CELL = 19;
const MAX_WEEKS = 53;
const MIN_WEEKS = 12;

function Stat({ label, value, note }: { label: string; value: string; note?: string }) {
  return (
    <div>
      <dt className="text-[10px] font-semibold uppercase tracking-[0.14em] text-foreground-subtle">{label}</dt>
      <dd className="mt-1 font-heading text-[22px] font-semibold leading-none text-foreground">
        {value}
        {note && <span className="ml-1 font-body text-[11.5px] font-normal text-foreground-subtle">{note}</span>}
      </dd>
    </div>
  );
}

export function PulsePanel({ series }: { series: DailySeries }) {
  const { ref, width } = useContainerWidth<HTMLDivElement>(900);
  // Veckor som ryms med läsbara rutor — men aldrig fler än serien täcker.
  const covered = Math.floor(series.counts.length / 7);
  const weeks = Math.max(MIN_WEEKS, Math.min(MAX_WEEKS, covered, Math.floor((width - LABEL_W + GAP) / (MIN_CELL + GAP))));
  const grid = useMemo(() => buildPulseGrid(series, weeks), [series, weeks]);
  const span = weeks >= 52 ? 'det senaste året' : `de senaste ${weeks} veckorna`;
  return (
    <Panel
      eyebrow="Puls"
      title="Aktivitet kring bolagen"
      description={`Möten, uppgifter, workshops och verktygskörningar per dag — ${span}`}
      href="/aktivitet"
      linkLabel="Hela loggen"
    >
      <div className="grid grid-cols-1 gap-5 lg:grid-cols-[minmax(0,1fr)_auto] lg:gap-8">
        <div ref={ref} className="min-w-0">
          <PulseHeatmap grid={grid} width={width} />
        </div>
        <dl className="grid grid-cols-3 gap-4 border-t border-default pt-4 lg:w-[168px] lg:grid-cols-1 lg:border-l lg:border-t-0 lg:pl-7 lg:pt-0">
          <Stat label="Aktiviteter" value={fmtInt(grid.total)} />
          <Stat label="Aktiva dagar" value={fmtInt(grid.activeDays)} note={`av ${fmtInt(grid.days)}`} />
          <Stat
            label="Toppdag"
            value={grid.best ? fmtInt(grid.best.count) : '–'}
            note={grid.best ? grid.best.label.split(' ').slice(1).join(' ') : undefined}
          />
        </dl>
      </div>
    </Panel>
  );
}

function PulseHeatmap({ grid, width }: { grid: PulseGrid; width: number }) {
  const [active, setActive] = useState<PulseCell | null>(null);
  const weeks = grid.weeks.length;
  const gap = GAP;
  const cell = Math.max(7, Math.min(MAX_CELL, Math.floor((width - LABEL_W - gap * (weeks - 1)) / Math.max(1, weeks))));
  const W = LABEL_W + weeks * cell + (weeks - 1) * gap;
  const TOP = 16;
  const Hh = TOP + 7 * cell + 6 * gap;

  const shown = active ?? null;

  return (
    <div className="min-w-0">
      <svg
        width={W}
        height={Hh}
        viewBox={`0 0 ${W} ${Hh}`}
        role="img"
        aria-label={`Aktivitet per dag de senaste ${weeks} veckorna: ${fmtInt(grid.total)} aktiviteter på ${grid.activeDays} av ${grid.days} dagar.`}
        className="block max-w-full"
        onPointerLeave={() => setActive(null)}
      >
        {DAY_LABELS.map((l, i) =>
          l ? (
            <text key={i} x={0} y={TOP + i * (cell + gap) + cell * 0.72} fontSize={9.5} fill="var(--color-foreground-subtle)">
              {l}
            </text>
          ) : null
        )}
        {grid.weeks.map((w, wi) => {
          const x = LABEL_W + wi * (cell + gap);
          return (
            <g key={w.start}>
              {w.monthLabel && (
                <text x={x} y={9} fontSize={9.5} fill="var(--color-foreground-subtle)">
                  {w.monthLabel}
                </text>
              )}
              {w.days.map((d, di) =>
                d ? (
                  <rect
                    key={d.date}
                    x={x}
                    y={TOP + di * (cell + gap)}
                    width={cell}
                    height={cell}
                    rx={Math.min(5, cell / 3.4)}
                    fill={levelFill(d.level)}
                    stroke={active?.date === d.date ? 'var(--color-foreground)' : 'transparent'}
                    strokeWidth={1.5}
                    tabIndex={-1}
                    onPointerEnter={() => setActive(d)}
                    onPointerDown={() => setActive(d)}
                  />
                ) : null
              )}
            </g>
          );
        })}
      </svg>

      <div className="mt-3 flex flex-wrap items-center justify-between gap-x-4 gap-y-2 text-[11.5px] text-foreground-subtle">
        <p className="min-h-[1.4em]" aria-live="polite">
          {shown ? (
            <>
              <span className="mx-tnum font-semibold text-foreground">{fmtInt(shown.count)}</span>{' '}
              {shown.count === 1 ? 'aktivitet' : 'aktiviteter'} · {shown.label}
            </>
          ) : (
            'Peka på en dag för att läsa av den.'
          )}
        </p>
        <span className="flex items-center gap-1.5" aria-hidden>
          Mindre
          {[0, 1, 2, 3, 4].map((l) => (
            <span key={l} className="inline-block h-2.5 w-2.5 rounded-[3px]" style={{ background: levelFill(l) }} />
          ))}
          Mer
        </span>
      </div>
    </div>
  );
}
