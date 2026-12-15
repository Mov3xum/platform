import 'server-only';
import type PocketBase from 'pocketbase';
import {
  HOME_SERIES_DAYS,
  PROGRAM_PHASES,
  QUARTERS,
  buildDailySeries,
  quarterOfDate,
  rollupGoalStatuses,
  stockholmDateKey,
  summarizeGoalsForHome,
  summarizeProgramStages,
  toPocketBaseDateTime,
  parseDateTimeInput,
  type DailySeries,
  type HomeGoalsSummary,
  type Quarter
} from '@platform/shared';
import { listAllForTenant } from '@/lib/pb.server';
import { computeMetric, computeMetricDailySeries } from '@/lib/metrics/registry';
import { loadGoalTree } from '@/lib/goals/data';
import { dueDayDiff, formatDueLabel } from '@/lib/overview/group';
import type { HomeInsightsData, HomePortfolio, HomeTask, HomeTasks } from './types';

/**
 * Läsvägen för Översiktens diagram (CLAUDE.md § 37.7). Allt läses med
 * användarens token (RLS § 21) och varje källa är fail-soft: en källa som
 * inte svarar ger `null` + en PII-fri rad i `notices`, aldrig en krasch och
 * aldrig en nolla som ser ut som ett värde. Bara räknare och etiketter
 * lämnar funktionen — inga rader.
 *
 * Periodiska nyckeltal (leads, fasbyten) läses som dagliga serier ur
 * metrikregistret (§ 41), så diagrammets summa är samma tal som
 * nyckeltalets periodvärde.
 */

export interface HomeInsightsAccess {
  /** Marknadsverktyget (leads). */
  leads: boolean;
  /** Bolag (portfölj, fasbyten, aktivitet). */
  portfolio: boolean;
  /** Måluppföljning. */
  goals: boolean;
  /** Mina uppgifter. */
  tasks: boolean;
}

interface StartupRow {
  id: string;
  phase: string;
  status?: string;
}

/** Pulskartan visar 53 veckor (måndag–söndag) — en vecka i marginal. */
const PULSE_DAYS = 54 * 7;
const PULSE_BATCH = 500;
const PULSE_MAX_ROWS = 8_000;
const PORTFOLIO_MAX_ROWS = 5_000;
const TASK_PAGE = 200;
const TASK_LIST = 4;

function addDaysKey(day: string, delta: number): string {
  const [y, m, d] = day.split('-').map(Number);
  return new Date(Date.UTC(y, (m || 1) - 1, (d || 1) + delta)).toISOString().slice(0, 10);
}

/** PB-datetime för svensk midnatt på ett datum (§ 38 — servern kör UTC). */
function pbDay(day: string): string {
  const at = parseDateTimeInput(`${day}T00:00`);
  return toPocketBaseDateTime(at ?? new Date(`${day}T00:00:00Z`));
}

async function loadPortfolio(): Promise<{ portfolio: HomePortfolio; notice?: string }> {
  const startups = await listAllForTenant<StartupRow>('startups', { sort: 'id', fields: 'id,phase,status', maxRows: PORTFOLIO_MAX_ROWS });
  const rows = startups.items;
  const active = rows.filter((s) => s.status === 'active');
  return {
    portfolio: {
      total: rows.length,
      active: active.length,
      inProgram: active.filter((s) => (PROGRAM_PHASES as readonly string[]).includes(s.phase)).length,
      // IRL visas inte på Översikt — stegen räknas utan bedömningar.
      stages: summarizeProgramStages(active, new Map())
    },
    notice: startups.complete ? undefined : `Portföljen räknas på de första ${rows.length} av ${startups.total} bolag.`
  };
}

/** Aktiviteter kring bolagen per dag — bara `created` hämtas, nyast först. */
async function loadPulse(pb: PocketBase, tenant: string, today: string): Promise<DailySeries> {
  const from = addDaysKey(today, -(PULSE_DAYS - 1));
  const filter = pb.filter('startup.tenant = {:t} && created >= {:from}', { t: tenant, from: pbDay(from) });
  const keys: string[] = [];
  let complete = true;
  for (let page = 1; ; page++) {
    const res = await pb.collection('activities').getList<{ created: string }>(page, PULSE_BATCH, {
      filter,
      fields: 'created',
      sort: '-created'
    });
    for (const row of res.items) {
      const at = new Date(row.created);
      if (!Number.isNaN(at.getTime())) keys.push(stockholmDateKey(at));
    }
    if (res.items.length === 0 || keys.length >= res.totalItems) break;
    if (keys.length >= PULSE_MAX_ROWS) {
      complete = false;
      break;
    }
  }
  return buildDailySeries(keys, today, PULSE_DAYS, complete);
}

/**
 * Kvartalet som visas: det senaste t.o.m. innevarande som har minst en
 * rapporterad status — i början av ett kvartal har ingen hunnit rapportera,
 * och ett tomt trafikljus säger ingenting. Utan rapportering alls: innevarande.
 */
async function loadGoals(pb: PocketBase, tenant: string, today: string): Promise<HomeGoalsSummary | 'none' | null> {
  const loaded = await loadGoalTree(pb, tenant);
  if (!loaded) return 'none';
  if (loaded.failed) return null;
  const { period, tree } = loaded;
  const currentYear = Number(today.slice(0, 4));
  const latest: Quarter = period.year < currentYear ? 4 : period.year > currentYear ? 1 : quarterOfDate(today);
  let quarter = latest;
  for (const q of [...QUARTERS].reverse()) {
    if (q > latest) continue;
    const r = rollupGoalStatuses(tree, q);
    if (r.on_track + r.risk + r.delayed + r.not_started + r.done > 0) {
      quarter = q;
      break;
    }
  }
  return summarizeGoalsForHome(tree, period.year, quarter);
}

interface TaskRow {
  id: string;
  description?: string;
  due_at?: string;
  mission?: string;
  startup?: string;
  expand?: { startup?: { name?: string } };
}

async function loadTasks(pb: PocketBase, tenant: string, userId: string, today: string): Promise<HomeTasks> {
  const now = new Date();
  const [list, open] = await Promise.all([
    pb.collection('tasks').getList<TaskRow>(1, TASK_PAGE, {
      filter: pb.filter('tenant = {:t} && owner = {:me} && status != "done" && status != "cancelled"', {
        t: tenant,
        me: userId
      }),
      // Daterade först (äldst förfallodatum överst), sedan odaterade.
      sort: '-due_at',
      expand: 'startup',
      fields: 'id,description,due_at,mission,startup,expand.startup.name'
    }),
    computeMetric('my_open_tasks', { pb, tenant, userId, today })
  ]);
  const rows = list.items.map((r) => ({ row: r, diff: dueDayDiff(r.due_at || undefined, now) }));
  rows.sort((a, b) => {
    if (a.diff === null && b.diff === null) return 0;
    if (a.diff === null) return 1;
    if (b.diff === null) return -1;
    return a.diff - b.diff;
  });
  const items: HomeTask[] = rows.slice(0, TASK_LIST).map(({ row, diff }) => ({
    id: row.id,
    title: (row.description || '').trim() || '(namnlös uppgift)',
    dueDiff: diff,
    dueLabel: row.due_at && diff !== null ? formatDueLabel(row.due_at, now) : null,
    startupName: row.expand?.startup?.name || undefined,
    href: '/inkorg'
  }));
  return {
    open: open.value ?? list.totalItems,
    overdue: rows.filter((r) => r.diff !== null && r.diff < 0).length,
    dueToday: rows.filter((r) => r.diff === 0).length,
    items
  };
}

export async function loadHomeInsights(
  pb: PocketBase,
  user: { id: string; tenant: string },
  access: HomeInsightsAccess,
  today: string
): Promise<HomeInsightsData> {
  const ctx = { pb, tenant: user.tenant, userId: user.id, today };
  const notices: string[] = [];
  const fail = (label: string) => (err: unknown) => {
    console.warn('[home] insight source failed', {
      source: label,
      tenant: user.tenant,
      error: err instanceof Error ? err.message : err
    });
    return null;
  };

  const [leads, advances, pulse, portfolioRes, goalsRes, tasks] = await Promise.all([
    access.leads ? computeMetricDailySeries('leads_in_period', ctx, HOME_SERIES_DAYS) : null,
    access.portfolio ? computeMetricDailySeries('phase_advances', ctx, HOME_SERIES_DAYS) : null,
    access.portfolio ? loadPulse(pb, user.tenant, today).catch(fail('pulse')) : null,
    access.portfolio ? loadPortfolio().catch(fail('portfolio')) : null,
    access.goals ? loadGoals(pb, user.tenant, today).catch(fail('goals')) : null,
    access.tasks ? loadTasks(pb, user.tenant, user.id, today).catch(fail('tasks')) : null
  ]);

  const goals = goalsRes === 'none' ? null : goalsRes;
  if (access.goals && goalsRes === null) notices.push('Målen kunde inte läsas.');
  if (access.tasks && !tasks) notices.push('Uppgifterna kunde inte läsas.');
  if (access.leads && !leads) notices.push('Inflödet kunde inte läsas.');
  if (access.portfolio && !advances) notices.push('Fashistoriken kunde inte läsas.');
  if (access.portfolio && !pulse) notices.push('Aktiviteterna kunde inte läsas.');
  if (access.portfolio && !portfolioRes) notices.push('Portföljen kunde inte läsas.');
  if (portfolioRes?.notice) notices.push(portfolioRes.notice);
  for (const [label, s] of [
    ['Inflödet', leads],
    ['Fasbytena', advances],
    ['Aktiviteterna', pulse]
  ] as const) {
    if (s && !s.complete) notices.push(`${label} är fler än vad som läses in — de äldsta dagarna saknas.`);
  }

  return {
    today,
    leads,
    advances,
    pulse,
    portfolio: portfolioRes?.portfolio ?? null,
    goals,
    goalsEmpty: access.goals && goalsRes === 'none',
    tasks,
    notices
  };
}
