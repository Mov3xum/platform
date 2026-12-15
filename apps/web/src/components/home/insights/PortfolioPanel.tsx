'use client';

import Link from 'next/link';
import { useState } from 'react';
import type { ProgramStage } from '@platform/shared';
import type { HomePortfolio } from '@/lib/home/types';
import { fmtInt } from './chart-utils';

/**
 * Portföljen per programsteg (CLAUDE.md § 37.7): en tunn, delad stapel över
 * de aktiva bolagen och en rad per steg med antal och andel.
 * Stegen är en ordnad kedja (Formation → Alumni) och ritas därför i EN nyans,
 * ljust → mörkt. Raden och dess del av stapeln lyfts tillsammans.
 */

const STAGE_COLOR: Record<ProgramStage, string> = {
  formation: 'var(--color-chart-seq-1)',
  incubation: 'var(--color-chart-seq-2)',
  acceleration: 'var(--color-chart-seq-3)',
  alumni: 'var(--color-chart-seq-4)'
};

const STAGE_HINT: Record<ProgramStage, string> = {
  formation: 'Inflöde, lead och Boost Chamber',
  incubation: 'Inkubation',
  acceleration: 'Prescale och acceleration',
  alumni: 'Alumni'
};

export function PortfolioPanel({ portfolio }: { portfolio: HomePortfolio }) {
  const [hover, setHover] = useState<ProgramStage | null>(null);
  const { stages } = portfolio;
  const staged = stages.stages.reduce((s, st) => s + st.count, 0);

  return (
    <div className="flex h-full flex-col">
      <div className="flex items-baseline gap-2">
        <span className="font-heading text-[30px] font-semibold leading-none tracking-[-0.02em] text-foreground">
          {fmtInt(portfolio.active)}
        </span>
        <span className="text-[12px] text-foreground-subtle">
          aktiva bolag{portfolio.total > portfolio.active ? ` av ${fmtInt(portfolio.total)}` : ''}
        </span>
      </div>

      {staged > 0 ? (
        <div className="mt-4 flex h-2.5 w-full gap-[2px]" aria-hidden>
          {stages.stages.map((st) =>
            st.count > 0 ? (
              <span
                key={st.stage}
                className="h-full rounded-full transition-opacity duration-150"
                style={{
                  flexGrow: st.count,
                  flexBasis: 0,
                  minWidth: 6,
                  background: STAGE_COLOR[st.stage],
                  opacity: hover && hover !== st.stage ? 0.28 : 1
                }}
              />
            ) : null
          )}
        </div>
      ) : (
        <div className="mt-4 h-2.5 w-full rounded-full bg-canvas-muted" aria-hidden />
      )}

      <ul className="mt-3 flex-1 divide-y divide-default">
        {stages.stages.map((st) => (
          <li key={st.stage}>
            <Link
              href={`/startups/inkubator?stage=${st.stage}`}
              onPointerEnter={() => setHover(st.stage)}
              onPointerLeave={() => setHover(null)}
              onFocus={() => setHover(st.stage)}
              onBlur={() => setHover(null)}
              title={STAGE_HINT[st.stage]}
              className="group -mx-2 flex items-center gap-3 rounded-lg px-2 py-2 transition hover:bg-canvas-subtle focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-movexum-pastell-lila dark:focus-visible:ring-movexum-morklila"
            >
              <span aria-hidden className="h-2.5 w-2.5 shrink-0 rounded-[3px]" style={{ background: STAGE_COLOR[st.stage] }} />
              <span className="min-w-0 flex-1 truncate text-[13px] font-medium text-foreground">{st.label}</span>
              <span className="mx-tnum w-10 text-right text-[11.5px] text-foreground-subtle">{st.pct} %</span>
              <span className="mx-tnum w-8 text-right font-heading text-[14px] font-semibold text-foreground">{fmtInt(st.count)}</span>
            </Link>
          </li>
        ))}
      </ul>

      {stages.unstaged > 0 && (
        <p className="mt-2 text-[11.5px] text-foreground-subtle">
          {fmtInt(stages.unstaged)} bolag står utanför stegen (pausade).
        </p>
      )}
    </div>
  );
}
