'use client';

import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { MONTHS_LONG_SV, MONTHS_SHORT_SV, dateAngleInYear, polarPoint, roundedAnnulusSectorPath } from '@platform/shared';
import type { HomeWheel } from '@/lib/home/types';
import { fmtInt } from './chart-utils';

/**
 * Årshjulet i enkel form (CLAUDE.md § 37.7): tolv månader i en ring, januari
 * överst och året medurs — samma läsning som /arshjul. Varje månad tonas
 * efter hur många aktiviteter som pågår i den (EN nyans, mer = starkare) och
 * en visare markerar idag. Månaden under pekaren läses av i mitten. Inga
 * kategorier, band eller listor här — det som händer härnäst står i Min dag
 * och kalendern, och hela hjulet finns ett klick bort.
 */

const SIZE = 264;
const C = SIZE / 2;
const R_OUT = 100;
const R_IN = 66;
const R_LABEL = 116;
const GAP_DEG = 1.3;
const LEVEL_MIX = [0, 24, 46, 70, 100];

function levelFill(level: number): string {
  if (level <= 0) return 'var(--color-canvas-muted)';
  return `color-mix(in srgb, var(--color-brand) ${LEVEL_MIX[level]}%, var(--color-surface))`;
}

const r1 = (n: number) => Math.round(n * 10) / 10;
const count = (n: number) => `${fmtInt(n)} ${n === 1 ? 'aktivitet' : 'aktiviteter'}`;

export function WheelPanel({ wheel, todayKey }: { wheel: HomeWheel; todayKey: string }) {
  const router = useRouter();
  const [hover, setHover] = useState<number | null>(null);
  const max = Math.max(0, ...wheel.months);
  const levelOf = (n: number) => (n <= 0 || max <= 0 ? 0 : Math.min(4, Math.max(1, Math.ceil((n / max) * 4))));
  const [ty, tm, td] = todayKey.split('-').map(Number);
  const today = new Date(ty, (tm || 1) - 1, td || 1);
  const todayAngle = dateAngleInYear(today, wheel.year);
  const thisMonth = today.getFullYear() === wheel.year ? today.getMonth() : -1;
  const busiest = max > 0 ? wheel.months.indexOf(max) : -1;
  const shown = hover ?? null;

  return (
    <div className="flex h-full flex-col items-center">
      <svg
        viewBox={`0 0 ${SIZE} ${SIZE}`}
        width="100%"
        style={{ maxWidth: 292 }}
        className="block h-auto"
        role="group"
        aria-label={`Årshjulet ${wheel.year}: ${count(wheel.total)}. ${wheel.months
          .map((n, i) => `${MONTHS_LONG_SV[i]} ${n}`)
          .join(', ')}.`}
        onPointerLeave={() => setHover(null)}
      >
        {wheel.months.map((n, i) => {
          const start = i * 30 + GAP_DEG;
          const end = (i + 1) * 30 - GAP_DEG;
          const label = polarPoint(C, C, R_LABEL, i * 30 + 15);
          const on = shown === i;
          return (
            <g key={i}>
              <path
                d={roundedAnnulusSectorPath(C, C, R_IN, R_OUT, start, end, 6)}
                fill={levelFill(levelOf(n))}
                stroke={on ? 'var(--color-foreground)' : 'transparent'}
                strokeWidth={1.5}
                tabIndex={0}
                role="link"
                aria-label={`${MONTHS_LONG_SV[i]}: ${count(n)}. Öppna årshjulet.`}
                className="cursor-pointer outline-none transition-opacity"
                onPointerEnter={() => setHover(i)}
                onPointerDown={() => setHover(i)}
                onFocus={() => setHover(i)}
                onBlur={() => setHover(null)}
                onClick={() => router.push('/arshjul')}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    router.push('/arshjul');
                  }
                }}
              />
              <text
                x={r1(label.x)}
                y={r1(label.y + 3.5)}
                textAnchor="middle"
                fontSize={9.5}
                fontWeight={i === thisMonth || on ? 700 : 500}
                fill={i === thisMonth || on ? 'var(--color-foreground)' : 'var(--color-foreground-subtle)'}
                pointerEvents="none"
              >
                {MONTHS_SHORT_SV[i].toLowerCase()}
              </text>
            </g>
          );
        })}

        {/* Idag-visaren: en hårlinje genom ringen med en prick ytterst. */}
        {todayAngle !== null &&
          (() => {
            const a = polarPoint(C, C, R_IN - 7, todayAngle);
            const b = polarPoint(C, C, R_OUT + 3, todayAngle);
            return (
              <g pointerEvents="none">
                <line x1={r1(a.x)} y1={r1(a.y)} x2={r1(b.x)} y2={r1(b.y)} stroke="var(--color-surface)" strokeWidth={5} strokeLinecap="round" />
                <line x1={r1(a.x)} y1={r1(a.y)} x2={r1(b.x)} y2={r1(b.y)} stroke="var(--color-foreground)" strokeWidth={1.75} strokeLinecap="round" />
                <circle cx={r1(a.x)} cy={r1(a.y)} r={3} fill="var(--color-foreground)" stroke="var(--color-surface)" strokeWidth={1.5} />
              </g>
            );
          })()}

        {/* Mitten: året, eller månaden under pekaren. */}
        <g pointerEvents="none">
          <text x={C} y={C - 12} textAnchor="middle" fontSize={9.5} fontWeight={600} letterSpacing="0.14em" fill="var(--color-foreground-subtle)">
            {(shown !== null ? MONTHS_LONG_SV[shown] : `Året ${wheel.year}`).toUpperCase()}
          </text>
          <text x={C} y={C + 16} textAnchor="middle" fontSize={30} fontWeight={600} fill="var(--color-foreground)" style={{ fontFamily: 'var(--font-heading)', letterSpacing: '-0.02em' }}>
            {fmtInt(shown !== null ? wheel.months[shown] : wheel.total)}
          </text>
          <text x={C} y={C + 32} textAnchor="middle" fontSize={10} fill="var(--color-foreground-subtle)">
            {(shown !== null ? wheel.months[shown] : wheel.total) === 1 ? 'aktivitet' : 'aktiviteter'}
          </text>
        </g>
      </svg>

      <dl className="mt-auto grid w-full grid-cols-2 gap-3 border-t border-default pt-3 text-[12px]">
        <div>
          <dt className="text-[10px] font-semibold uppercase tracking-[0.14em] text-foreground-subtle">Den här månaden</dt>
          <dd className="mt-0.5 text-foreground">
            <span className="mx-tnum font-medium">{thisMonth >= 0 ? count(wheel.months[thisMonth]) : '–'}</span>
          </dd>
        </div>
        <div>
          <dt className="text-[10px] font-semibold uppercase tracking-[0.14em] text-foreground-subtle">Mest att göra</dt>
          <dd className="mt-0.5 text-foreground">
            {busiest >= 0 ? (
              <>
                <span className="font-medium">{MONTHS_LONG_SV[busiest]}</span>{' '}
                <span className="mx-tnum text-foreground-subtle">{fmtInt(max)}</span>
              </>
            ) : (
              '–'
            )}
          </dd>
        </div>
      </dl>
    </div>
  );
}
