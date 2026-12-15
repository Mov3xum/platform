'use client';

import Link from 'next/link';
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import {
  HOME_PERIODS,
  HOME_PERIOD_DEFAULT,
  HOME_PERIOD_GRAIN,
  HOME_PERIOD_LABEL,
  HOME_PERIOD_PHRASE,
  bucketSeries,
  parseHomePeriod,
  trendTotals,
  type DailySeries,
  type HomePeriod,
  type TrendTotals
} from '@platform/shared';
import type { HomeInsightsData, HomeWheel } from '@/lib/home/types';
import { Icon } from '@/components/proto/Icon';
import { Panel, PanelEmpty, Segmented } from './Panel';
import { Sparkline, TrendChart, TrendTable, type TrendMode } from './TrendChart';
import { PulsePanel } from './PulseHeatmap';
import { PortfolioPanel } from './PortfolioPanel';
import { GoalsPanel } from './GoalsPanel';
import { WheelPanel } from './WheelPanel';
import { fmtInt, fmtSigned } from './chart-utils';

/**
 * Översiktens övre halva (CLAUDE.md § 37.7): hälsning, periodväljare,
 * nyckeltal, trenddiagram och panelerna portfölj · årshjul · mål · puls.
 * Periodväljaren ligger i EN rad överst och styr allt under den — nyckeltal
 * och diagram räknas om på samma urval, direkt i webbläsaren, ur de dagliga
 * serier servern redan läst (inga nya anrop). Ren presentation: all data
 * kommer färdig och RLS-filtrerad från `page.tsx`.
 */

const PERIOD_STORAGE_KEY = 'movexum-home-period';

type SeriesKey = 'leads' | 'advances';

interface SeriesDef {
  key: SeriesKey;
  tab: string;
  /** Plural, gemener — "leads", "fasbyten". */
  unit: string;
  /** Mening efter talet: "nya leads". */
  phrase: string;
  href: string;
  linkLabel: string;
  series: DailySeries;
}

function DeltaChip({ totals, phrase }: { totals: TrendTotals; phrase: string }) {
  const { delta, deltaPct, previous } = totals;
  // Två accenter på sidan (§ 37.7): uppgång i brand, nedgång i orange, annars neutralt.
  const tone =
    delta > 0
      ? 'bg-brand/10 text-brand dark:bg-brand/15'
      : delta < 0
        ? 'bg-movexum-orange/15 text-movexum-morkorange dark:text-movexum-orange'
        : 'bg-canvas-muted text-foreground-subtle';
  return (
    <span
      className={`mx-tnum inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-full px-2 py-0.5 text-[11px] font-semibold ${tone}`}
      title={`${fmtInt(previous)} ${phrase}`}
    >
      <span aria-hidden>{delta > 0 ? '↑' : delta < 0 ? '↓' : '→'}</span>
      {deltaPct !== null ? `${fmtSigned(deltaPct)} %` : fmtSigned(delta)}
    </span>
  );
}

function Tile({
  label,
  value,
  hint,
  href,
  chip,
  spark,
  meter,
  alert
}: {
  label: string;
  value: string;
  hint?: ReactNode;
  href: string;
  chip?: ReactNode;
  spark?: ReactNode;
  /** 0–1 — tunn mätare under talet. */
  meter?: number | null;
  /** Orange prick före hinten (något kräver uppmärksamhet). */
  alert?: boolean;
}) {
  return (
    <Link
      href={href}
      className="group relative flex min-w-0 flex-col justify-between gap-3 bg-surface px-4 py-4 transition hover:bg-canvas-subtle focus-visible:z-10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-movexum-pastell-lila dark:focus-visible:ring-movexum-morklila sm:px-5"
    >
      <div className="flex items-center justify-between gap-2">
        <span className="truncate text-[10.5px] font-semibold uppercase tracking-[0.1em] text-foreground-subtle">{label}</span>
        <Icon
          name="arrow-up-right"
          size={11}
          className="shrink-0 text-foreground-subtle opacity-0 transition group-hover:opacity-100 group-focus-visible:opacity-100"
        />
      </div>
      <div className="min-w-0">
        <div className="flex items-end justify-between gap-2">
          <div className="flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-1">
            <span className="font-heading text-[28px] font-semibold leading-none tracking-[-0.02em] text-foreground">{value}</span>
            {chip}
          </div>
          {spark && <span className="hidden shrink-0 sm:block xl:hidden 2xl:block">{spark}</span>}
        </div>
        {hint && (
          <div className="mt-2 flex items-center gap-1.5 text-[11.5px] leading-snug text-foreground-subtle">
            {alert && <span aria-hidden className="h-1.5 w-1.5 shrink-0 rounded-full bg-movexum-orange" />}
            <span className="truncate">{hint}</span>
          </div>
        )}
      </div>
      {typeof meter === 'number' && (
        <div className="h-1 w-full overflow-hidden rounded-full bg-brand/15" aria-hidden>
          <div className="h-full rounded-full bg-brand transition-[width] duration-500" style={{ width: `${Math.round(Math.min(1, Math.max(0, meter)) * 100)}%` }} />
        </div>
      )}
    </Link>
  );
}

export function HomeInsights({
  hello,
  dateLine,
  brief,
  data,
  agendaCount,
  wheel,
  side,
  calendar
}: {
  hello: string;
  dateLine: string;
  /** Dagens läge i korta led ("2 saker på agendan idag"). */
  brief: string[];
  data: HomeInsightsData;
  /** Poster på agendan de närmaste sju dagarna; null när kalendern inte visas. */
  agendaCount: number | null;
  /** Årshjulet i enkel form; null när användaren inte når årshjulet. */
  wheel: HomeWheel | null;
  /** Kortet bredvid trenddiagrammet (Min dag). */
  side: ReactNode;
  /** Kalendern — ligger direkt under trenddiagrammet. */
  calendar?: ReactNode;
}) {
  const [period, setPeriod] = useState<HomePeriod>(HOME_PERIOD_DEFAULT);
  const [mode, setMode] = useState<TrendMode>('period');
  const [table, setTable] = useState(false);
  const [seriesKey, setSeriesKey] = useState<SeriesKey>('leads');

  // Senaste valda period följer med per webbläsare (bekvämlighet, ingen datakälla).
  useEffect(() => {
    try {
      const saved = window.localStorage.getItem(PERIOD_STORAGE_KEY);
      if (saved) setPeriod(parseHomePeriod(saved));
    } catch {
      /* privat läge — standardperioden gäller */
    }
  }, []);
  const choosePeriod = (p: HomePeriod) => {
    setPeriod(p);
    try {
      window.localStorage.setItem(PERIOD_STORAGE_KEY, p);
    } catch {
      /* ignoreras */
    }
  };

  const seriesDefs = useMemo<SeriesDef[]>(() => {
    const out: SeriesDef[] = [];
    if (data.leads)
      out.push({
        key: 'leads',
        tab: 'Inflöde',
        unit: 'leads',
        phrase: 'nya leads',
        href: '/startupkompassen/leads',
        linkLabel: 'Alla leads',
        series: data.leads
      });
    if (data.advances)
      out.push({
        key: 'advances',
        tab: 'Gått vidare',
        unit: 'fasbyten',
        phrase: 'bolag har gått vidare till nästa fas',
        href: '/startups',
        linkLabel: 'Portföljen',
        series: data.advances
      });
    return out;
  }, [data.leads, data.advances]);

  const computed = useMemo(
    () =>
      seriesDefs.map((def) => {
        const buckets = bucketSeries(def.series, period);
        return { def, buckets, totals: trendTotals(buckets) };
      }),
    [seriesDefs, period]
  );
  const activeSeries = computed.find((c) => c.def.key === seriesKey) ?? computed[0] ?? null;
  const leads = computed.find((c) => c.def.key === 'leads') ?? null;
  const advances = computed.find((c) => c.def.key === 'advances') ?? null;

  const prevPhrase = `perioden före`;
  const { portfolio, goals, tasks } = data;

  const tiles: ReactNode[] = [];
  if (portfolio) {
    tiles.push(
      <Tile
        key="active"
        label="Aktiva bolag"
        value={fmtInt(portfolio.active)}
        hint={portfolio.inProgram !== null ? `${fmtInt(portfolio.inProgram)} i inkubation och acceleration` : 'i inkubatorn just nu'}
        href="/startups"
      />
    );
  }
  if (leads) {
    tiles.push(
      <Tile
        key="leads"
        label="Nya leads"
        value={fmtInt(leads.totals.current)}
        hint={HOME_PERIOD_PHRASE[period]}
        href="/startupkompassen/leads"
        chip={<DeltaChip totals={leads.totals} phrase={`leads ${prevPhrase}`} />}
        spark={<Sparkline values={leads.buckets.map((b) => b.value)} />}
      />
    );
  }
  if (advances) {
    tiles.push(
      <Tile
        key="advances"
        label="Gått vidare"
        value={fmtInt(advances.totals.current)}
        hint="fasbyten framåt"
        href="/startups"
        chip={<DeltaChip totals={advances.totals} phrase={`fasbyten ${prevPhrase}`} />}
        spark={<Sparkline values={advances.buckets.map((b) => b.value)} />}
      />
    );
  }
  if (goals) {
    tiles.push(
      <Tile
        key="goals"
        label="Mål i fas"
        value={goals.healthPct === null ? '–' : `${goals.healthPct} %`}
        hint={`Q${goals.quarter} ${goals.year} · ${fmtInt(goals.reported)} av ${fmtInt(goals.total)} rapporterade`}
        href={`/mal?ar=${goals.year}&q=${goals.quarter}`}
        meter={goals.healthPct === null ? null : goals.healthPct / 100}
      />
    );
  }
  if (tasks) {
    tiles.push(
      <Tile
        key="tasks"
        label="Mina uppgifter"
        value={tasks.open === null ? '–' : fmtInt(tasks.open)}
        hint={
          tasks.overdue > 0
            ? `${fmtInt(tasks.overdue)} ${tasks.overdue === 1 ? 'försenad' : 'försenade'}`
            : tasks.dueToday > 0
              ? `${fmtInt(tasks.dueToday)} förfaller idag`
              : 'inget försenat'
        }
        alert={tasks.overdue > 0}
        href="/inkorg"
      />
    );
  }
  if (agendaCount !== null) {
    tiles.push(
      <Tile key="agenda" label="På agendan" value={fmtInt(agendaCount)} hint="de närmaste sju dagarna" href="/arshjul" />
    );
  }

  const tileCols =
    tiles.length >= 6 ? 'xl:grid-cols-6' : tiles.length === 5 ? 'xl:grid-cols-5' : tiles.length === 4 ? 'xl:grid-cols-4' : 'xl:grid-cols-3';
  const bento = [portfolio ? 'portfolio' : null, wheel ? 'wheel' : null, goals || data.goalsEmpty ? 'goals' : null].filter(Boolean);
  const bentoCols = bento.length >= 3 ? 'lg:grid-cols-3' : bento.length === 2 ? 'lg:grid-cols-2' : '';

  return (
    <div className="space-y-4 sm:space-y-5">
      {/* ── Hälsning + periodväljare ─────────────────────────────────── */}
      <header className="flex flex-wrap items-end justify-between gap-x-8 gap-y-4 pb-1">
        <div className="min-w-0">
          <div className="text-[11px] font-semibold uppercase tracking-[0.16em] text-foreground-subtle">{dateLine}</div>
          <h1 className="mt-1.5 font-heading text-[28px] font-semibold leading-[1.08] tracking-tight text-foreground md:text-[36px]">
            {hello}
          </h1>
          {brief.length > 0 && (
            <p className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-1 text-[13.5px] text-foreground-muted">
              {brief.map((b, i) => (
                <span key={b} className="inline-flex items-center gap-2">
                  {i > 0 && <span aria-hidden className="h-1 w-1 rounded-full bg-[var(--color-border-strong)]" />}
                  {b}
                </span>
              ))}
            </p>
          )}
        </div>
        {computed.length > 0 && (
          <div className="flex items-center gap-2.5">
            <span className="hidden text-[11.5px] text-foreground-subtle sm:inline">Period</span>
            <Segmented
              label="Period för nyckeltal och diagram"
              value={period}
              onChange={choosePeriod}
              options={HOME_PERIODS.map((p) => ({ value: p, label: HOME_PERIOD_LABEL[p] }))}
            />
          </div>
        )}
      </header>

      {/* ── Nyckeltal ────────────────────────────────────────────────── */}
      {tiles.length > 0 && (
        <div className={`mx-dash-card grid grid-cols-2 gap-px overflow-hidden !bg-[var(--color-border-default)] md:grid-cols-3 ${tileCols}`}>
          {tiles}
          {/* Fyller ut sista raden så hårlinjerna inte lämnar en grå ruta. */}
          {tiles.length % 2 === 1 && <div className="bg-surface md:hidden" aria-hidden />}
          {tiles.length % 3 !== 0 &&
            Array.from({ length: 3 - (tiles.length % 3) }, (_, i) => (
              <div key={i} className="hidden bg-surface md:block xl:hidden" aria-hidden />
            ))}
        </div>
      )}

      {/* ── Trend + Min dag ──────────────────────────────────────────── */}
      <div className="grid grid-cols-1 gap-4 sm:gap-5 xl:grid-cols-12">
        {activeSeries ? (
          <Panel
            className="xl:col-span-8"
            eyebrow="Utveckling"
            title={
              computed.length > 1 ? (
                <span className="flex items-center gap-4">
                  {computed.map((c) => {
                    const on = c.def.key === activeSeries.def.key;
                    return (
                      <button
                        key={c.def.key}
                        type="button"
                        aria-pressed={on}
                        onClick={() => setSeriesKey(c.def.key)}
                        className={`relative pb-1 transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-movexum-pastell-lila dark:focus-visible:ring-movexum-morklila ${
                          on ? 'text-foreground' : 'text-foreground-subtle hover:text-foreground'
                        }`}
                      >
                        {c.def.tab}
                        <span
                          aria-hidden
                          className={`absolute inset-x-0 -bottom-px h-[2px] rounded-full bg-brand transition-opacity ${on ? 'opacity-100' : 'opacity-0'}`}
                        />
                      </button>
                    );
                  })}
                </span>
              ) : (
                activeSeries.def.tab
              )
            }
            actions={
              <>
                <Segmented
                  size="sm"
                  label="Visning"
                  value={mode}
                  onChange={setMode}
                  options={[
                    { value: 'period', label: HOME_PERIOD_GRAIN[period].replace('per ', 'Per ') },
                    { value: 'cumulative', label: 'Ackumulerat' }
                  ]}
                />
                <button
                  type="button"
                  aria-pressed={table}
                  onClick={() => setTable((t) => !t)}
                  title={table ? 'Visa som diagram' : 'Visa som tabell'}
                  className={`inline-flex h-7 w-7 items-center justify-center rounded-full border transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-movexum-pastell-lila dark:focus-visible:ring-movexum-morklila ${
                    table ? 'border-brand text-brand' : 'border-default text-foreground-subtle hover:text-foreground'
                  }`}
                >
                  <Icon name={table ? 'graph' : 'table'} size={13} />
                  <span className="sr-only">{table ? 'Visa som diagram' : 'Visa som tabell'}</span>
                </button>
              </>
            }
          >
            <div className="flex flex-wrap items-end justify-between gap-x-6 gap-y-3">
              <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
                <span className="font-heading text-[52px] font-semibold leading-[0.95] tracking-[-0.03em] text-foreground">
                  {fmtInt(activeSeries.totals.current)}
                </span>
                <span className="text-[13px] text-foreground-muted">
                  {activeSeries.def.phrase} {HOME_PERIOD_PHRASE[period]}
                </span>
                <DeltaChip totals={activeSeries.totals} phrase={`${activeSeries.def.unit} ${prevPhrase}`} />
              </div>
              <div className="flex items-center gap-4 text-[11.5px] text-foreground-muted">
                <span className="inline-flex items-center gap-1.5">
                  <span aria-hidden className="h-[2px] w-4 rounded-full bg-brand" />
                  Perioden
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <span aria-hidden className="h-[2px] w-4 rounded-full" style={{ background: 'var(--color-chart-context)' }} />
                  Perioden före
                  <span className="mx-tnum text-foreground-subtle">({fmtInt(activeSeries.totals.previous)})</span>
                </span>
              </div>
            </div>
            <div className="mt-4">
              {table ? (
                <TrendTable
                  buckets={activeSeries.buckets}
                  mode={mode}
                  unit={activeSeries.def.unit}
                  currentLabel="Perioden"
                  previousLabel="Perioden före"
                />
              ) : (
                <TrendChart
                  buckets={activeSeries.buckets}
                  mode={mode}
                  unit={activeSeries.def.unit}
                  currentLabel="Perioden"
                  previousLabel="Perioden före"
                />
              )}
            </div>
            {!activeSeries.def.series.complete && (
              <p className="mt-2 text-[11.5px] text-movexum-morkorange dark:text-movexum-orange">
                Underlaget är större än vad som läses in — de äldsta dagarna saknas, så summan är en nedre gräns.
              </p>
            )}
          </Panel>
        ) : null}
        <div className={activeSeries ? 'min-w-0 xl:col-span-4' : 'min-w-0 xl:col-span-12'}>{side}</div>
      </div>

      {calendar ? <div className="min-w-0">{calendar}</div> : null}

      {/* ── Portfölj · Årshjul · Mål ──────────────────────────────────── */}
      {bento.length > 0 && (
        <div className={`grid grid-cols-1 gap-4 sm:gap-5 ${bentoCols}`}>
          {portfolio && (
            <Panel eyebrow="Portföljen" title="Bolag per programsteg" href="/startups" linkLabel="Alla bolag">
              <PortfolioPanel portfolio={portfolio} />
            </Panel>
          )}
          {wheel && (
            <Panel eyebrow="Årshjulet" title={`Verksamhetsåret ${wheel.year}`} href="/arshjul" linkLabel="Hela hjulet">
              {wheel.total > 0 ? (
                <WheelPanel wheel={wheel} todayKey={data.today} />
              ) : (
                <PanelEmpty href="/arshjul" cta="Öppna årshjulet">
                  Årshjulet för {wheel.year} är tomt. Lägg in årets återkommande aktiviteter — eller be chatten göra det —
                  så visas beläggningen per månad här.
                </PanelEmpty>
              )}
            </Panel>
          )}
          {(goals || data.goalsEmpty) && (
            <Panel
              eyebrow={goals ? `Verksamhetsplanen · Q${goals.quarter} ${goals.year}` : 'Verksamhetsplanen'}
              title="Målens läge"
              href={goals ? `/mal?ar=${goals.year}&q=${goals.quarter}` : '/mal'}
              linkLabel="Måluppföljning"
            >
              {goals && goals.total > 0 ? (
                <GoalsPanel goals={goals} />
              ) : (
                <PanelEmpty href="/mal" cta="Öppna måluppföljningen">
                  {goals
                    ? 'Verksamhetsåret har inga mål med indikatorer än. Lägg in målen — sedan visas läget per kvartal här.'
                    : 'Inget verksamhetsår finns än. När ledningen lagt in årets mål visas läget per kvartal här.'}
                </PanelEmpty>
              )}
            </Panel>
          )}
        </div>
      )}

      {/* ── Puls ─────────────────────────────────────────────────────── */}
      {data.pulse && <PulsePanel series={data.pulse} />}

      {data.notices.length > 0 && (
        <p className="text-[11.5px] leading-relaxed text-foreground-subtle" role="status">
          {data.notices.join(' ')}
        </p>
      )}
    </div>
  );
}
