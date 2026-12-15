// Dashboardens insikter (CLAUDE.md § 37.7) — ren, IO-fri logik bakom
// diagrammen på Översikt: dagliga tidsserier, perioder (30 dagar / 90 dagar /
// 12 månader) med jämförelse mot perioden före, pulskartan (aktivitet per
// dag) och målens läge. Ingen PII — bara räknare
// och etiketter. Enhetstestat i home-insights.test.ts.

import { addDays, addMonths, daysBetween, parseDateOnlyLocal, toDateOnly } from './date-only';
import {
  GOAL_FOCUS_AREA_LABELS,
  GOAL_STATUS_LABELS,
  goalKindOf,
  rollupGoalStatuses,
  type GoalFocusArea,
  type GoalStatus,
  type GoalStatusRollup,
  type GoalTree,
  type Quarter
} from './goals';

const MONTHS_SHORT_SV = ['jan', 'feb', 'mar', 'apr', 'maj', 'jun', 'jul', 'aug', 'sep', 'okt', 'nov', 'dec'];
const MONTHS_LONG_SV = [
  'januari',
  'februari',
  'mars',
  'april',
  'maj',
  'juni',
  'juli',
  'augusti',
  'september',
  'oktober',
  'november',
  'december'
];
const WEEKDAYS_SHORT_SV = ['sön', 'mån', 'tis', 'ons', 'tors', 'fre', 'lör'];

// ─── Dagliga tidsserier ─────────────────────────────────────────────────────

/**
 * Antal händelser per dag. `counts[i]` gäller dagen `end − (counts.length − 1 − i)`,
 * så sista elementet är `end` (idag, svensk kalender).
 */
export interface DailySeries {
  /** Sista dagen i serien, ÅÅÅÅ-MM-DD. */
  end: string;
  counts: number[];
  /** false när underlaget kapades vid läsningen — summor är då en nedre gräns. */
  complete: boolean;
}

/**
 * Så många dagar bakåt läses: 24 hela kalendermånader (12 månader + samma
 * månader året före) med marginal för skottår och innevarande månad.
 */
export const HOME_SERIES_DAYS = 765;

/** Bygger en daglig serie ur datumnycklar (ÅÅÅÅ-MM-DD); dagar utanför fönstret räknas inte. */
export function buildDailySeries(
  dayKeys: Iterable<string | null | undefined>,
  end: string,
  days: number = HOME_SERIES_DAYS,
  complete = true
): DailySeries {
  const n = Math.max(1, Math.trunc(days));
  const counts = new Array<number>(n).fill(0);
  if (!parseDateOnlyLocal(end)) return { end, counts, complete: false };
  for (const key of dayKeys) {
    if (!key) continue;
    const day = key.slice(0, 10);
    if (!parseDateOnlyLocal(day)) continue;
    const offset = daysBetween(day, end);
    if (offset < 0 || offset >= n) continue;
    counts[n - 1 - offset] += 1;
  }
  return { end, counts, complete };
}

/** Första dagen serien täcker. */
export function seriesStart(series: DailySeries): string {
  const end = parseDateOnlyLocal(series.end);
  if (!end) return series.end;
  return toDateOnly(addDays(end, -(series.counts.length - 1)));
}

/** Summa för dagarna `from` (inkl.) till `to` (exkl.). Dagar utanför serien räknas som 0. */
export function sumSeriesRange(series: DailySeries, from: string, to: string): number {
  const n = series.counts.length;
  // Index för en dag: n − 1 − (end − dag).
  const first = n - 1 - daysBetween(from, series.end);
  const last = n - 1 - daysBetween(to, series.end); // exklusivt
  let sum = 0;
  for (let i = Math.max(0, first); i < Math.min(n, last); i++) sum += series.counts[i];
  return sum;
}

// ─── Perioder ───────────────────────────────────────────────────────────────

export const HOME_PERIODS = ['30d', '90d', '12m'] as const;
export type HomePeriod = (typeof HOME_PERIODS)[number];
export const HOME_PERIOD_DEFAULT: HomePeriod = '90d';

export const HOME_PERIOD_LABEL: Record<HomePeriod, string> = {
  '30d': '30 dagar',
  '90d': '90 dagar',
  '12m': '12 månader'
};

/** Hur perioden beskrivs i löptext ("senaste 30 dagarna"). */
export const HOME_PERIOD_PHRASE: Record<HomePeriod, string> = {
  '30d': 'senaste 30 dagarna',
  '90d': 'senaste 13 veckorna',
  '12m': 'senaste 12 månaderna'
};

/** Vad en punkt i diagrammet är ("per dag"). */
export const HOME_PERIOD_GRAIN: Record<HomePeriod, string> = {
  '30d': 'per dag',
  '90d': 'per vecka',
  '12m': 'per månad'
};

export function parseHomePeriod(raw: unknown): HomePeriod {
  return (HOME_PERIODS as readonly string[]).includes(String(raw)) ? (raw as HomePeriod) : HOME_PERIOD_DEFAULT;
}

export interface TrendBucket {
  /** Första dagen (inkl.) och dagen efter den sista (exkl.). */
  from: string;
  to: string;
  /** Kort etikett för axeln ("15 dec", "dec"). */
  label: string;
  /** Utskriven etikett för tooltip och tabell ("15 december", "8–14 december", "december 2026"). */
  longLabel: string;
  value: number;
  /** Samma hink i perioden före. */
  previous: number;
  /** Etikett för jämförelsehinken ("15 november", "december 2025"). */
  previousLabel: string;
  /** true för en påbörjad kalendermånad — värdet gäller "hittills". */
  partial: boolean;
}

function dayLabel(d: Date, long = false): string {
  return `${d.getDate()} ${(long ? MONTHS_LONG_SV : MONTHS_SHORT_SV)[d.getMonth()]}`;
}

function rangeLabel(from: Date, toInclusive: Date): string {
  if (from.getMonth() === toInclusive.getMonth()) {
    return `${from.getDate()}–${toInclusive.getDate()} ${MONTHS_LONG_SV[from.getMonth()]}`;
  }
  return `${dayLabel(from)} – ${dayLabel(toInclusive)}`;
}

/**
 * Delar serien i hinkar för vald period, med samma hink i perioden före:
 *   - 30 dagar: 30 dagshinkar, jämförda med de 30 dagarna före.
 *   - 90 dagar: 13 rullande sjudagarsfönster som slutar idag, jämförda med de 91 dagarna före.
 *   - 12 månader: 12 kalendermånader (innevarande månad sist, märkt `partial`),
 *     jämförda med samma månad året före — för innevarande månad lika många dagar.
 */
export function bucketSeries(series: DailySeries, period: HomePeriod): TrendBucket[] {
  const end = parseDateOnlyLocal(series.end);
  if (!end) return [];
  const tomorrow = addDays(end, 1);
  const sum = (from: Date, to: Date) => sumSeriesRange(series, toDateOnly(from), toDateOnly(to));
  const out: TrendBucket[] = [];

  if (period === '30d') {
    for (let i = 29; i >= 0; i--) {
      const day = addDays(end, -i);
      const next = addDays(day, 1);
      const prevDay = addDays(day, -30);
      out.push({
        from: toDateOnly(day),
        to: toDateOnly(next),
        label: dayLabel(day),
        longLabel: `${WEEKDAYS_SHORT_SV[day.getDay()]} ${dayLabel(day, true)}`,
        value: sum(day, next),
        previous: sum(prevDay, addDays(prevDay, 1)),
        previousLabel: dayLabel(prevDay, true),
        partial: false
      });
    }
    return out;
  }

  if (period === '90d') {
    for (let i = 12; i >= 0; i--) {
      const to = addDays(tomorrow, -7 * i);
      const from = addDays(to, -7);
      const prevFrom = addDays(from, -91);
      const prevTo = addDays(to, -91);
      out.push({
        from: toDateOnly(from),
        to: toDateOnly(to),
        label: dayLabel(from),
        longLabel: rangeLabel(from, addDays(to, -1)),
        value: sum(from, to),
        previous: sum(prevFrom, prevTo),
        previousLabel: rangeLabel(prevFrom, addDays(prevTo, -1)),
        partial: false
      });
    }
    return out;
  }

  const thisMonth = new Date(end.getFullYear(), end.getMonth(), 1);
  for (let i = 11; i >= 0; i--) {
    const from = addMonths(thisMonth, -i);
    const monthEnd = addMonths(from, 1);
    const partial = i === 0 && toDateOnly(monthEnd) !== toDateOnly(tomorrow);
    const to = i === 0 ? tomorrow : monthEnd;
    const prevFrom = addMonths(from, -12);
    // Innevarande månad jämförs med lika många dagar i samma månad året före.
    const prevTo = i === 0 ? addDays(prevFrom, daysBetween(toDateOnly(from), toDateOnly(to))) : addMonths(prevFrom, 1);
    out.push({
      from: toDateOnly(from),
      to: toDateOnly(to),
      label: MONTHS_SHORT_SV[from.getMonth()],
      longLabel: `${MONTHS_LONG_SV[from.getMonth()]} ${from.getFullYear()}`,
      value: sum(from, to),
      previous: sum(prevFrom, prevTo),
      previousLabel: `${MONTHS_LONG_SV[prevFrom.getMonth()]} ${prevFrom.getFullYear()}`,
      partial
    });
  }
  return out;
}

export interface TrendTotals {
  current: number;
  previous: number;
  delta: number;
  /** Förändring i procent (heltal); null när perioden före var 0. */
  deltaPct: number | null;
}

export function trendTotals(buckets: readonly TrendBucket[]): TrendTotals {
  const current = buckets.reduce((s, b) => s + b.value, 0);
  const previous = buckets.reduce((s, b) => s + b.previous, 0);
  return {
    current,
    previous,
    delta: current - previous,
    deltaPct: previous > 0 ? Math.round(((current - previous) / previous) * 100) : null
  };
}

/** Löpande summa — för läget "Ackumulerat". */
export function cumulative(values: readonly number[]): number[] {
  let run = 0;
  return values.map((v) => (run += v));
}

/** "Snygga" axelsteg: 1, 2, 5, 10, 20, 50 … */
export function niceStep(max: number, targetTicks = 4): number {
  if (!(max > 0)) return 1;
  const raw = max / targetTicks;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const norm = raw / mag;
  const step = norm <= 1 ? 1 : norm <= 2 ? 2 : norm <= 5 ? 5 : 10;
  return Math.max(1, step * mag);
}

/** Axelns steg och topp för ett största värde (toppen är alltid en hel tick ≥ max). */
export function niceScale(max: number, targetTicks = 4): { step: number; top: number; ticks: number[] } {
  const step = niceStep(Math.max(1, max), targetTicks);
  const top = Math.max(step, Math.ceil(Math.max(1, max) / step) * step);
  const ticks: number[] = [];
  for (let v = 0; v <= top + step / 2; v += step) ticks.push(v);
  return { step, top, ticks };
}

// ─── Pulskartan (aktivitet per dag) ─────────────────────────────────────────

export interface PulseCell {
  date: string;
  count: number;
  /** 0 = inget, 1–4 = stigande intensitet relativt periodens toppdag. */
  level: 0 | 1 | 2 | 3 | 4;
  /** Utskriven etikett: "tis 15 december". */
  label: string;
}

export interface PulseWeek {
  /** Måndagen i veckan. */
  start: string;
  /** Månadsetikett på den vecka där en ny månad börjar ("dec"). */
  monthLabel?: string;
  /** Måndag → söndag; `null` för dagar efter idag eller före serien. */
  days: (PulseCell | null)[];
}

export interface PulseGrid {
  weeks: PulseWeek[];
  total: number;
  activeDays: number;
  /** Antal dagar i fönstret t.o.m. idag. */
  days: number;
  max: number;
  best: PulseCell | null;
  /** Dagar i följd med aktivitet fram till idag (eller igår om idag är tom). */
  streak: number;
}

/**
 * Lägger serien i ett veckorutnät (måndag först) över de senaste `weeks`
 * veckorna, med innevarande vecka sist. Intensiteten delas i fyra steg
 * relativt toppdagen i fönstret.
 */
export function buildPulseGrid(series: DailySeries, weeks = 26): PulseGrid {
  const end = parseDateOnlyLocal(series.end);
  const empty: PulseGrid = { weeks: [], total: 0, activeDays: 0, days: 0, max: 0, best: null, streak: 0 };
  if (!end) return empty;
  const n = series.counts.length;
  const mondayOffset = (end.getDay() + 6) % 7; // mån = 0
  const firstMonday = addDays(end, -mondayOffset - 7 * (Math.max(1, weeks) - 1));
  const firstCovered = addDays(end, -(n - 1));

  const cells: { date: Date; count: number }[] = [];
  for (let d = new Date(firstMonday); d.getTime() <= end.getTime(); d = addDays(d, 1)) {
    if (d.getTime() < firstCovered.getTime()) continue;
    const idx = n - 1 - daysBetween(toDateOnly(d), series.end);
    cells.push({ date: d, count: series.counts[idx] ?? 0 });
  }
  const max = cells.reduce((m, c) => Math.max(m, c.count), 0);
  const levelOf = (count: number): PulseCell['level'] => {
    if (count <= 0 || max <= 0) return 0;
    return Math.min(4, Math.max(1, Math.ceil((count / max) * 4))) as PulseCell['level'];
  };
  const toCell = (c: { date: Date; count: number }): PulseCell => ({
    date: toDateOnly(c.date),
    count: c.count,
    level: levelOf(c.count),
    label: `${WEEKDAYS_SHORT_SV[c.date.getDay()]} ${dayLabel(c.date, true)}`
  });
  const byDate = new Map(cells.map((c) => [toDateOnly(c.date), toCell(c)]));

  const out: PulseWeek[] = [];
  let lastMonth = -1;
  for (let w = 0; w < Math.max(1, weeks); w++) {
    const monday = addDays(firstMonday, w * 7);
    const days: (PulseCell | null)[] = [];
    for (let i = 0; i < 7; i++) days.push(byDate.get(toDateOnly(addDays(monday, i))) ?? null);
    // Månadsetiketten sätts på veckan som innehåller den första i månaden (eller den första veckan).
    const sunday = addDays(monday, 6);
    let monthLabel: string | undefined;
    if (w === 0) {
      monthLabel = MONTHS_SHORT_SV[monday.getMonth()];
      lastMonth = sunday.getMonth();
    } else if (sunday.getMonth() !== lastMonth) {
      monthLabel = MONTHS_SHORT_SV[sunday.getMonth()];
      lastMonth = sunday.getMonth();
    }
    out.push({ start: toDateOnly(monday), monthLabel, days });
  }

  const all = cells.map(toCell);
  let streak = 0;
  for (let i = all.length - 1; i >= 0; i--) {
    if (all[i].count > 0) streak++;
    else if (i === all.length - 1) continue; // idag får vara tom utan att bryta sviten
    else break;
  }
  const best = all.reduce<PulseCell | null>((b, c) => (c.count > 0 && (!b || c.count > b.count) ? c : b), null);
  return {
    weeks: out,
    total: all.reduce((s, c) => s + c.count, 0),
    activeDays: all.filter((c) => c.count > 0).length,
    days: all.length,
    max,
    best,
    streak
  };
}

// ─── Målens läge ────────────────────────────────────────────────────────────

/** Ordningen statusarna visas i (bäst → sämst → okänt). */
export const HOME_GOAL_STATUS_ORDER: readonly (GoalStatus | 'unreported')[] = [
  'done',
  'on_track',
  'delayed',
  'risk',
  'not_started',
  'unreported'
];

export interface HomeGoalAttention {
  goalId: string;
  goalTitle: string;
  indicator: string;
  status: GoalStatus;
  statusLabel: string;
}

export interface HomeGoalArea {
  area: GoalFocusArea;
  label: string;
  rollup: GoalStatusRollup;
  /** Antal indikatorer i området. */
  total: number;
}

export interface HomeGoalsSummary {
  year: number;
  quarter: Quarter;
  rollup: GoalStatusRollup;
  /** Antal indikatorer totalt. */
  total: number;
  /** Indikatorer med rapporterad status i kvartalet. */
  reported: number;
  /** Andel av de rapporterade som är i fas eller klara (heltal %); null utan rapportering. */
  healthPct: number | null;
  goals: number;
  areas: HomeGoalArea[];
  /** Indikatorer som är i risk eller försenade — risk först. */
  attention: HomeGoalAttention[];
}

function rollupTotal(r: GoalStatusRollup): number {
  return r.on_track + r.risk + r.delayed + r.not_started + r.done + r.unreported;
}

/**
 * Sammanfattar organisationens mål för ett kvartal: totalt, per fokusområde
 * och det som kräver uppmärksamhet. Bara ÖVERGRIPANDE mål räknas — en
 * medarbetares personliga mål hör inte hemma på den gemensamma startsidan.
 */
export function summarizeGoalsForHome(tree: GoalTree, year: number, quarter: Quarter, maxAttention = 4): HomeGoalsSummary {
  const nodes = tree.nodes.filter((n) => goalKindOf(n.goal) === 'overall');
  const rollup = rollupGoalStatuses(nodes, quarter);
  const total = rollupTotal(rollup);
  const reported = total - rollup.unreported;
  const areas: HomeGoalArea[] = tree.areas
    .map((a) => {
      const r = rollupGoalStatuses(a.overall, quarter);
      return { area: a.area, label: GOAL_FOCUS_AREA_LABELS[a.area] ?? a.label, rollup: r, total: rollupTotal(r) };
    })
    .filter((a) => a.total > 0);
  const attention: HomeGoalAttention[] = [];
  for (const wanted of ['risk', 'delayed'] as const) {
    for (const node of nodes) {
      for (const ind of node.indicators) {
        const entry = ind.byQuarter[quarter];
        if (!entry || entry.status !== wanted) continue;
        attention.push({
          goalId: node.goal.id,
          goalTitle: node.goal.title,
          indicator: ind.indicator.label,
          status: wanted,
          statusLabel: GOAL_STATUS_LABELS[wanted]
        });
      }
    }
  }
  return {
    year,
    quarter,
    rollup,
    total,
    reported,
    healthPct: reported > 0 ? Math.round(((rollup.on_track + rollup.done) / reported) * 100) : null,
    goals: nodes.length,
    areas,
    attention: attention.slice(0, Math.max(0, maxAttention))
  };
}

// ─── Dagens läge ────────────────────────────────────────────────────────────

/** "3 saker", "1 sak" — svensk pluralform för räknade substantiv. */
export function swedishCount(n: number, singular: string, plural: string): string {
  return `${n.toLocaleString('sv-SE')} ${n === 1 ? singular : plural}`;
}
