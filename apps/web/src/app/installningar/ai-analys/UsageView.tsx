import Link from 'next/link';
import type { ReactNode } from 'react';
import { escFilter } from '@/lib/pb-filter';
import type { getServerPb, SessionUser } from '@/lib/auth.server';
import { hasRole } from '@/lib/rbac';
import { aiAnalysHref } from './paths';
import { RailSection, RailItem, RailStat, RailEmpty } from '@/components/PageRail';
import {
  toolCategoryLabels,
  toolRunStatusLabels,
  type ToolCategory,
  type ToolRunStatus
} from '@/lib/labels';
import { estimateCostUsd } from '@/lib/ai/mistral';
import { collectPages } from '@/lib/ai/usage-rollup';
import { loadPeriodUsageTotals, type PeriodUsageTotals } from '@/lib/ai/usage-totals.server';
import {
  co2GramsForTokens,
  waterMlForTokens,
  formatCo2Grams,
  formatWaterMl,
  summarizeChatFeedback
} from '@platform/shared';
import type {
  ChatFeedback,
  Tool,
  ToolRun,
  ToolRunFeedback,
  Role,
  AiUsageEvent,
  AiUsageSurface
} from '@platform/shared';

type RangeKey = '7d' | '30d' | '90d';

const RANGE_DAYS: Record<RangeKey, number> = {
  '7d': 7,
  '30d': 30,
  '90d': 90
};

const RANGE_LABELS: Record<RangeKey, string> = {
  '7d': '7 dagar',
  '30d': '30 dagar',
  '90d': '90 dagar'
};

const SURFACE_LABELS: Record<AiUsageSurface, string> = {
  toolbox: 'Verktyg (Toolbox)',
  tool_chat: 'Verktygschatt',
  dashboard_chat: 'Dashboard-chatt',
  startup_chat: 'Intagschatt (publik)',
  intl: 'Översättning',
  suggestions: 'Förslag',
  workshop_run: 'Workshop',
  connector_chat: 'Connector-chatt',
  deep_chat: 'Djupa jobb'
};

const ROLE_LABELS: Record<Role, string> = {
  admin: 'Admin',
  incubator_lead: 'Movexum-personal',
  coach: 'Coach',
  mentor: 'Mentor',
  partner: 'Partner',
  startup_member: 'Startup',
  observer: 'Observer'
};

function isRangeKey(value: string | undefined): value is RangeKey {
  return value === '7d' || value === '30d' || value === '90d';
}

function formatNumber(n: number): string {
  return new Intl.NumberFormat('sv-SE').format(n);
}

function formatCostUsd(n: number): string {
  if (n === 0) return '$0';
  if (n < 0.01) return '<$0.01';
  if (n < 1) return `$${n.toFixed(2)}`;
  return `$${n.toFixed(2)}`;
}

function formatPercent(n: number): string {
  return `${(n * 100).toFixed(0)}%`;
}

function dateKey(iso: string): string {
  return iso.slice(0, 10);
}

/**
 * Konverterar JS ISO-datetime (`2026-04-18T16:07:58.324Z`) till PB:s
 * filter-vänliga format (`2026-04-18 16:07:58.324Z`). PocketBase 0.23
 * datetime-parsern accepterar inte `T`-separatorn i filter-literaler
 * och returnerar HTTP 400 om man försöker.
 */
function pbDate(iso: string): string {
  return iso.replace('T', ' ');
}

/**
 * Plockar ut den mest informativa felsträngen från en PB-SDK-error.
 * PB SDK-fel kommer med shape: { status, url, response: { code, message, data } }.
 */
function formatPbError(err: unknown): string {
  if (!err || typeof err !== 'object') return String(err);
  const anyErr = err as Record<string, unknown>;
  const status = anyErr.status as number | undefined;
  const url = anyErr.url as string | undefined;
  const response = anyErr.response as Record<string, unknown> | undefined;
  const responseMessage =
    response && typeof response.message === 'string'
      ? (response.message as string)
      : undefined;
  const responseData =
    response && typeof response.data === 'object'
      ? JSON.stringify(response.data)
      : undefined;
  const baseMessage =
    typeof anyErr.message === 'string' ? (anyErr.message as string) : 'Okänt fel';
  const parts: string[] = [];
  if (status) parts.push(`HTTP ${status}`);
  if (responseMessage) parts.push(responseMessage);
  else parts.push(baseMessage);
  if (responseData && responseData !== '{}') parts.push(responseData);
  if (url) parts.push(`url=${url}`);
  return parts.join(' · ');
}

interface PeriodRows<T> {
  current: T[];
  /** PB:s exakta antal rader i innevarande period (även när läsningen kapats). */
  currentTotal: number;
  /** false = taket nåddes → fördelningar ur `current` är en nedre gräns. */
  currentComplete: boolean;
  /** Exakt antal rader i föregående period (bara räknat, inga rader lästa). */
  previousCount: number;
  /** True när PB inte stödde datumfiltret (created-fält saknas) och perioden fönstrats i JS. */
  degraded: boolean;
}

/** Tak per kollektion och period — aldrig en tyst kapning (§ 33.4). */
const PERIOD_MAX_ROWS = 10_000;

/**
 * Laddar innevarande periods rader (paginerat, bara `fields`, med tak) och
 * föregående periods ANTAL för en tenant-scopad kollektion. Tidigare lästes
 * en enda sida om 500 rader och resten tappades tyst. Fail-soft: PB svarar
 * HTTP 400 på `created`-filter/-sortering när autodate-fälten saknas (PB
 * v0.23-buggen, CLAUDE.md § 23.6; fixas av migration 1700000128) — då hämtas
 * raderna utan datumfilter och fönstras i JS i stället. Rader utan
 * tidsstämpel räknas till innevarande period (hellre synliga än
 * borttappade). PB:s datumsträngar jämför korrekt lexikografiskt.
 */
async function loadPeriodRows<T extends { created?: string }>(
  pb: Awaited<ReturnType<typeof getServerPb>>,
  collection: string,
  tenant: string,
  sincePb: string,
  prevSincePb: string,
  fields: string
): Promise<PeriodRows<T>> {
  try {
    const current = await collectPages<T>(
      (page, perPage) =>
        pb.collection(collection).getList<T>(page, perPage, {
          filter: pb.filter('tenant = {:tenant} && created >= {:since}', {
            tenant,
            since: sincePb
          }),
          fields,
          sort: '-created'
        }),
      { maxRows: PERIOD_MAX_ROWS }
    );
    const previous = await pb.collection(collection).getList(1, 1, {
      filter: pb.filter(
        'tenant = {:tenant} && created >= {:prevSince} && created < {:since}',
        { tenant, prevSince: prevSincePb, since: sincePb }
      ),
      fields: 'id'
    });
    return {
      current: current.items,
      currentTotal: current.total,
      currentComplete: current.complete,
      previousCount: previous.totalItems,
      degraded: false
    };
  } catch {
    const res = await collectPages<T>(
      (page, perPage) =>
        pb.collection(collection).getList<T>(page, perPage, {
          filter: pb.filter('tenant = {:tenant}', { tenant }),
          fields
        }),
      { maxRows: PERIOD_MAX_ROWS }
    );
    const current = res.items.filter((r) => !r.created || r.created >= sincePb);
    const previousCount = res.items.filter(
      (r) => Boolean(r.created) && (r.created as string) >= prevSincePb && (r.created as string) < sincePb
    ).length;
    current.sort((a, b) => String(b.created || '').localeCompare(String(a.created || '')));
    return {
      current,
      currentTotal: current.length,
      currentComplete: res.complete,
      previousCount,
      degraded: true
    };
  }
}

const RUN_FIELDS =
  'id,tool,status,tokens_in,tokens_out,cost_estimate_usd,model,triggered_by,created,started_at,completed_at';
const EVENT_FIELDS = 'id,model,surface,tokens_in,tokens_out,cost_estimate_usd,created';

function buildDailyBuckets(days: number): { key: string; label: string }[] {  const out: { key: string; label: string }[] = [];
  const today = new Date();
  today.setUTCHours(0, 0, 0, 0);
  for (let i = days - 1; i >= 0; i--) {
    const d = new Date(today);
    d.setUTCDate(today.getUTCDate() - i);
    const iso = d.toISOString().slice(0, 10);
    const label = `${d.getUTCDate()}/${d.getUTCMonth() + 1}`;
    out.push({ key: iso, label });
  }
  return out;
}

interface UserRecord {
  id: string;
  display_name?: string;
  email?: string;
  roles?: string[];
}

interface ActivityRecord {
  id: string;
  startup?: string;
  type?: string;
  kind?: string;
  tool?: string;
  workshop?: string;
  owner?: string;
  created: string;
}

const MODULE_KIND_MAP: { module: string; label: string; kinds: string[] }[] = [
  { module: 'agenter', label: 'AI-agenter', kinds: ['tool_run'] },
  {
    module: 'education',
    label: 'Utbildning',
    kinds: ['workshop_assignment', 'workshop_run']
  },
  { module: 'uppdrag', label: 'Uppdrag & möten', kinds: ['manual'] }
];

export interface UsageViewResult {
  content: ReactNode;
  rail: ReactNode;
  meta: ReactNode;
}

/**
 * Vyn "Användning" under Inställningar → AI-analys (f.d. `/insights`):
 * agentkörningar, tokens, kostnad, kvalitetsfeedback och adoption per
 * period. RBAC (admin/incubator_lead) och tenant enforce:as av sidan som
 * anropar; reads går via användarens token (RLS, § 21).
 */
export async function loadUsageView({
  user,
  pb,
  rangeParam
}: {
  user: SessionUser;
  pb: Awaited<ReturnType<typeof getServerPb>>;
  rangeParam?: string;
}): Promise<UsageViewResult> {
  const range: RangeKey = isRangeKey(rangeParam) ? rangeParam : '30d';
  const days = RANGE_DAYS[range];

  const sinceIso = new Date(Date.now() - days * 24 * 60 * 60 * 1000).toISOString();
  const previousSinceIso = new Date(
    Date.now() - days * 2 * 24 * 60 * 60 * 1000
  ).toISOString();

  // ── Load tool runs (current + previous period) ──────────────────────
  let runs: ToolRun[] = [];
  let runsTotal = 0;
  let runsComplete = true;
  let previousRunsCount = 0;
  let runsLoadFailed = false;
  let runsLoadError: string | undefined;
  let runsDegraded = false;
  try {
    const loaded = await loadPeriodRows<ToolRun>(
      pb,
      'tool_runs',
      user.tenant,
      pbDate(sinceIso),
      pbDate(previousSinceIso),
      RUN_FIELDS
    );
    runs = loaded.current;
    runsTotal = loaded.currentTotal;
    runsComplete = loaded.currentComplete;
    previousRunsCount = loaded.previousCount;
    runsDegraded = loaded.degraded;
  } catch (error) {
    runsLoadFailed = true;
    runsLoadError = formatPbError(error);
    console.error('[insights] failed to load tool_runs', {
      tenant: user.tenant,
      error
    });
  }

  // ── Load ai_usage_events (källa av sanning för tokens + kostnad) ────
  let events: AiUsageEvent[] = [];
  let eventsTotal = 0;
  let eventsComplete = true;
  let previousEventsCount = 0;
  let eventsLoadError: string | undefined;
  let eventsDegraded = false;
  try {
    const loaded = await loadPeriodRows<AiUsageEvent>(
      pb,
      'ai_usage_events',
      user.tenant,
      pbDate(sinceIso),
      pbDate(previousSinceIso),
      EVENT_FIELDS
    );
    events = loaded.current;
    eventsTotal = loaded.currentTotal;
    eventsComplete = loaded.currentComplete;
    previousEventsCount = loaded.previousCount;
    eventsDegraded = loaded.degraded;
  } catch (error) {
    eventsLoadError = formatPbError(error);
    // Fail-soft: collectionen kan saknas på äldre PB-instanser.
    console.warn('[insights] ai_usage_events unavailable', {
      tenant: user.tenant,
      error
    });
  }

  // ── Load tools (registry) ───────────────────────────────────────────
  let tools: Tool[] = [];
  try {
    const list = await pb.collection('tools').getList<Tool>(1, 500, {
      filter: pb.filter('tenant = {:tenant}', { tenant: user.tenant }),
      sort: 'name'
    });
    tools = list.items;
  } catch {
    /* ignore */
  }
  const toolById = new Map(tools.map((t) => [t.id, t]));

  // ── Load activities for module-adoption signal ──────────────────────
  let activities: ActivityRecord[] = [];
  let activitiesComplete = true;
  try {
    const list = await collectPages<ActivityRecord>(
      (page, perPage) =>
        pb.collection('activities').getList<ActivityRecord>(page, perPage, {
          filter: pb.filter('tenant = {:tenant} && created >= {:since}', {
            tenant: user.tenant,
            since: pbDate(sinceIso)
          }),
          fields: 'id,startup,kind,created',
          sort: '-created'
        }),
      { maxRows: PERIOD_MAX_ROWS }
    );
    activities = list.items;
    activitiesComplete = list.complete;
  } catch {
    /* ignore */
  }

  // ── Load explicit quality feedback (👍/👎) ─────────────────────────
  let feedback: ToolRunFeedback[] = [];
  let feedbackComplete = true;
  let feedbackLoadError: string | undefined;
  try {
    const list = await collectPages<ToolRunFeedback>(
      (page, perPage) =>
        pb.collection('tool_run_feedback').getList<ToolRunFeedback>(page, perPage, {
          filter: pb.filter('tenant = {:tenant} && created >= {:since}', {
            tenant: user.tenant,
            since: pbDate(sinceIso)
          }),
          sort: '-created'
        }),
      { maxRows: PERIOD_MAX_ROWS }
    );
    feedback = list.items;
    feedbackComplete = list.complete;
  } catch (error) {
    feedbackLoadError = formatPbError(error);
    // Fail-soft: collectionen kan saknas på äldre PB-instanser.
    console.warn('[insights] tool_run_feedback unavailable', {
      tenant: user.tenant,
      error
    });
  }

  // ── Tumme upp/ned på svar i chatten (§ 9.10) ───────────────────────
  // Raderna bär betyg, kommentar, modell och agent — aldrig samtalet
  // (chat_threads är ägaren-bara). RLS: ledningen (som når den här vyn) ser
  // tenantens rader.
  let chatFeedback: ChatFeedback[] = [];
  let chatFeedbackComplete = true;
  let chatFeedbackMissing = false;
  try {
    const list = await collectPages<ChatFeedback>(
      (page, perPage) =>
        pb.collection('chat_feedback').getList<ChatFeedback>(page, perPage, {
          filter: pb.filter('tenant = {:tenant} && created >= {:since}', {
            tenant: user.tenant,
            since: pbDate(sinceIso)
          }),
          fields: 'id,rating,reason,model,agent,created',
          sort: '-created'
        }),
      { maxRows: PERIOD_MAX_ROWS }
    );
    chatFeedback = list.items;
    chatFeedbackComplete = list.complete;
  } catch (error) {
    // Fail-soft: kollektionen saknas tills migration 1700000234 körts.
    chatFeedbackMissing = formatPbError(error).includes('404');
    console.warn('[insights] chat_feedback unavailable', { tenant: user.tenant, error });
  }

  // ── Load users referenced in runs (for role attribution) ────────────
  const userIds = Array.from(new Set(runs.map((r) => r.triggered_by).filter(Boolean)));
  const usersById = new Map<string, UserRecord>();
  if (userIds.length > 0) {
    try {
      const filter = userIds.map((id) => `id = "${id}"`).join(' || ');
      const list = await pb.collection('users').getList<UserRecord>(1, 500, {
        filter: `(${filter}) && tenant = "${escFilter(user.tenant)}"`
      });
      for (const u of list.items) usersById.set(u.id, u);
    } catch {
      /* ignore */
    }
  }

  // ── KPI aggregations ────────────────────────────────────────────────
  const totalRuns = runs.length;
  const succeededRuns = runs.filter((r) => r.status === 'succeeded').length;
  const failedRuns = runs.filter((r) => r.status === 'failed').length;
  const runningRuns = runs.filter(
    (r) => r.status === 'running' || r.status === 'queued'
  ).length;
  const successRate = totalRuns > 0 ? succeededRuns / totalRuns : 0;

  // Tokens & kostnad: single source of truth = ai_usage_events.
  // Fallback till tool_runs om events-collectionen är tom/saknas på
  // äldre PB-instanser så vi aldrig visar nollor när det finns data.
  const eventsHaveData = events.length > 0;
  // Kapad event-läsning → hämta totalerna ur månadsrollupen (exakt för hela
  // månader, verifierad mot PB:s exakta antal) + delmånaden som events. Är
  // även den kapad visas totalerna som nedre gräns (aldrig tyst partiellt).
  let rollupTotals: PeriodUsageTotals | null = null;
  if (eventsHaveData && !eventsComplete) {
    try {
      rollupTotals = await loadPeriodUsageTotals(pb, {
        tenant: user.tenant,
        sincePb: pbDate(sinceIso)
      });
    } catch {
      rollupTotals = null;
    }
  }
  const totalsComplete = eventsHaveData
    ? eventsComplete || Boolean(rollupTotals?.complete)
    : runsComplete;
  const totalTokensIn = rollupTotals
    ? rollupTotals.total.tokensIn
    : eventsHaveData
      ? events.reduce((acc, e) => acc + (e.tokens_in || 0), 0)
      : runs.reduce((acc, r) => acc + (r.tokens_in || 0), 0);
  const totalTokensOut = rollupTotals
    ? rollupTotals.total.tokensOut
    : eventsHaveData
      ? events.reduce((acc, e) => acc + (e.tokens_out || 0), 0)
      : runs.reduce((acc, r) => acc + (r.tokens_out || 0), 0);
  const totalTokens = totalTokensIn + totalTokensOut;

  const totalCostUsd = rollupTotals
    ? rollupTotals.total.costUsd
    : eventsHaveData
    ? events.reduce((acc, e) => acc + (e.cost_estimate_usd || 0), 0)
    : runs.reduce((acc, r) => {
        if (r.cost_estimate_usd && r.cost_estimate_usd > 0)
          return acc + r.cost_estimate_usd;
        if (r.model) {
          return acc + estimateCostUsd(r.model, r.tokens_in || 0, r.tokens_out || 0);
        }
        return acc;
      }, 0);

  // Aktivitet inkluderar både toolbox-runs och övriga chatt-anrop.
  // Antalen är EXAKTA (PB:s totalItems) även när raderna kapats.
  const totalAiCalls = eventsTotal || runsTotal;
  const previousAiCalls = previousEventsCount || previousRunsCount;

  // Föregående-period-delta utgår från total AI-aktivitet (alla ytor)
  // när vi har events; annars från toolbox-runs som fallback.
  const deltaRunsPct =
    previousAiCalls > 0
      ? (totalAiCalls - previousAiCalls) / previousAiCalls
      : totalAiCalls > 0
        ? 1
        : 0;

  // Avg duration (succeeded only, requires started_at & completed_at)
  const durations = runs
    .filter((r) => r.status === 'succeeded' && r.started_at && r.completed_at)
    .map((r) => {
      const start = new Date(r.started_at as string).getTime();
      const end = new Date(r.completed_at as string).getTime();
      return Math.max(0, (end - start) / 1000);
    })
    .filter((d) => d > 0 && d < 600);
  const avgDurationSec =
    durations.length > 0
      ? durations.reduce((a, b) => a + b, 0) / durations.length
      : 0;

  // ── Daily trend ─────────────────────────────────────────────────────
  const buckets = buildDailyBuckets(days);
  const runsByDay = new Map<string, number>();
  for (const r of runs) {
    const key = dateKey(r.created);
    runsByDay.set(key, (runsByDay.get(key) || 0) + 1);
  }
  const trend = buckets.map((b) => runsByDay.get(b.key) || 0);
  const trendMax = Math.max(1, ...trend);

  // ── Runs by tool ────────────────────────────────────────────────────
  const runsByTool = new Map<string, { count: number; cost: number; failed: number }>();
  for (const r of runs) {
    const entry = runsByTool.get(r.tool) || { count: 0, cost: 0, failed: 0 };
    entry.count += 1;
    if (r.status === 'failed') entry.failed += 1;
    if (r.cost_estimate_usd) entry.cost += r.cost_estimate_usd;
    else if (r.model)
      entry.cost += estimateCostUsd(r.model, r.tokens_in || 0, r.tokens_out || 0);
    runsByTool.set(r.tool, entry);
  }
  const topTools = Array.from(runsByTool.entries())
    .map(([toolId, m]) => ({ toolId, tool: toolById.get(toolId), ...m }))
    .sort((a, b) => b.count - a.count)
    .slice(0, 8);

  const topToolsRail = topTools.slice(0, 6);

  // ── Runs by category ────────────────────────────────────────────────
  const runsByCategory = new Map<ToolCategory, number>();
  for (const r of runs) {
    const tool = toolById.get(r.tool);
    if (!tool) continue;
    runsByCategory.set(tool.category, (runsByCategory.get(tool.category) || 0) + 1);
  }

  // ── Calls by model (från ai_usage_events, eller fallback till tool_runs) ──
  const modelMap = new Map<string, { count: number; cost: number; tokens: number }>();
  if (eventsHaveData) {
    for (const e of events) {
      const key = e.model || '—';
      const entry = modelMap.get(key) || { count: 0, cost: 0, tokens: 0 };
      entry.count += 1;
      entry.tokens += (e.tokens_in || 0) + (e.tokens_out || 0);
      entry.cost += e.cost_estimate_usd || 0;
      modelMap.set(key, entry);
    }
  } else {
    for (const r of runs) {
      const key = r.model || '—';
      const entry = modelMap.get(key) || { count: 0, cost: 0, tokens: 0 };
      entry.count += 1;
      entry.tokens += (r.tokens_in || 0) + (r.tokens_out || 0);
      if (r.cost_estimate_usd) entry.cost += r.cost_estimate_usd;
      else if (r.model)
        entry.cost += estimateCostUsd(r.model, r.tokens_in || 0, r.tokens_out || 0);
      modelMap.set(key, entry);
    }
  }
  const modelRows = Array.from(modelMap.entries())
    .map(([model, m]) => ({ model, ...m }))
    .sort((a, b) => b.count - a.count);

  // ── Calls by surface (visar var AI-spendet faktiskt ligger) ─────────
  const surfaceMap = new Map<
    AiUsageSurface,
    { count: number; cost: number; tokens: number }
  >();
  for (const e of events) {
    const entry =
      surfaceMap.get(e.surface) || { count: 0, cost: 0, tokens: 0 };
    entry.count += 1;
    entry.tokens += (e.tokens_in || 0) + (e.tokens_out || 0);
    entry.cost += e.cost_estimate_usd || 0;
    surfaceMap.set(e.surface, entry);
  }
  const surfaceRows = Array.from(surfaceMap.entries())
    .map(([surface, m]) => ({ surface, ...m }))
    .sort((a, b) => b.count - a.count);
  const surfaceCountTotal =
    surfaceRows.reduce((acc, row) => acc + row.count, 0) || 1;

  // ── Runs by user / role ─────────────────────────────────────────────
  const runsByUser = new Map<string, number>();
  for (const r of runs) {
    if (!r.triggered_by) continue;
    runsByUser.set(r.triggered_by, (runsByUser.get(r.triggered_by) || 0) + 1);
  }
  const topUsers = Array.from(runsByUser.entries())
    .map(([userId, count]) => {
      const u = usersById.get(userId);
      return {
        userId,
        name: u?.display_name || u?.email || 'Okänd användare',
        roles: ((u?.roles || []) as Role[]) || [],
        count
      };
    })
    .sort((a, b) => b.count - a.count)
    .slice(0, 8);

  const runsByRole = new Map<string, number>();
  for (const r of runs) {
    if (!r.triggered_by) continue;
    const u = usersById.get(r.triggered_by);
    const roles = (u?.roles || []) as Role[];
    if (roles.length === 0) {
      runsByRole.set('okänd', (runsByRole.get('okänd') || 0) + 1);
    } else {
      // Attribute to the highest-privilege role only to avoid double-counting.
      const order: Role[] = [
        'admin',
        'incubator_lead',
        'coach',
        'mentor',
        'partner',
        'startup_member',
        'observer'
      ];
      const primary = order.find((r0) => roles.includes(r0)) || roles[0];
      runsByRole.set(primary, (runsByRole.get(primary) || 0) + 1);
    }
  }
  const roleRows = Array.from(runsByRole.entries())
    .map(([role, count]) => ({ role, count }))
    .sort((a, b) => b.count - a.count);

  // ── Module adoption from activities ─────────────────────────────────
  const moduleStats = MODULE_KIND_MAP.map((m) => {
    const matching = activities.filter((a) => {
      const kind = a.kind || 'manual';
      return m.kinds.includes(kind);
    });
    const distinctStartups = new Set(
      matching.map((a) => a.startup).filter((s): s is string => Boolean(s))
    );
    return {
      module: m.module,
      label: m.label,
      kinds: m.kinds,
      activityCount: matching.length,
      distinctStartups: distinctStartups.size
    };
  });

  const totalActivities = activities.length;
  const distinctActiveStartups = new Set(
    activities.map((a) => a.startup).filter((s): s is string => Boolean(s))
  ).size;

  // ── AI quality feedback (👍/👎) ─────────────────────────────────────
  const feedbackTotal = feedback.length;
  const feedbackDown = feedback.filter((f) => f.rating === 'down').length;
  const feedbackUp = feedbackTotal - feedbackDown;
  const downRate = feedbackTotal > 0 ? feedbackDown / feedbackTotal : 0;

  const feedbackByTool = new Map<string, { up: number; down: number }>();
  for (const f of feedback) {
    const key = f.tool || '—';
    const entry = feedbackByTool.get(key) || { up: 0, down: 0 };
    if (f.rating === 'down') entry.down += 1;
    else entry.up += 1;
    feedbackByTool.set(key, entry);
  }
  const feedbackToolRows = Array.from(feedbackByTool.entries())
    .map(([toolId, m]) => {
      const total = m.up + m.down;
      return {
        toolId,
        tool: toolById.get(toolId),
        up: m.up,
        down: m.down,
        total,
        downRate: total > 0 ? m.down / total : 0
      };
    })
    .sort((a, b) => b.down - a.down || b.total - a.total);

  // Review-kö: senaste 👎 med orsak (människa-i-loopen → promptfix).
  const recentDowns = feedback.filter((f) => f.rating === 'down').slice(0, 10);

  // ── Chattens tumme upp/ned (§ 9.10) ────────────────────────────────
  const chatQuality = summarizeChatFeedback(chatFeedback);
  // Review-kö: de senaste med tumme ned (raderna är redan sorterade nyast först).
  const chatRecentDowns = chatFeedback.filter((f) => f.rating === 'down').slice(0, 10);

  // ── Ärlighet om kapade läsningar (§ 33.4) ─────────────────────────
  // Totaler (tokens/kostnad/CO₂) är exakta när events lästes kompletta eller
  // månadsrollupen täckte dem; annars "≥". Fördelningar (per modell/yta/
  // verktyg/dag) bygger på de lästa raderna och är då en nedre gräns.
  const lowerBound = totalsComplete ? '' : '≥ ';
  const truncatedSources: string[] = [];
  if (!eventsComplete) {
    truncatedSources.push(
      `AI-anrop (${formatNumber(events.length)} av ${formatNumber(eventsTotal)} lästa)`
    );
  }
  if (!runsComplete) {
    truncatedSources.push(
      `agentkörningar (${formatNumber(runs.length)} av ${formatNumber(runsTotal)} lästa)`
    );
  }
  if (!activitiesComplete) truncatedSources.push('aktiviteter');
  if (!feedbackComplete) truncatedSources.push('kvalitetsfeedback');
  if (!chatFeedbackComplete) truncatedSources.push('feedback i chatten');

  // ── Right rail ──────────────────────────────────────────────────────
  const rail = (
    <>
      <RailSection label="Översikt">
        <div className="grid grid-cols-2 gap-2 px-2">
          <RailStat
            label="AI-anrop"
            value={formatNumber(totalAiCalls)}
            hint={
              previousAiCalls > 0 || totalAiCalls > 0
                ? `${deltaRunsPct >= 0 ? '+' : ''}${(deltaRunsPct * 100).toFixed(0)}% mot föregående`
                : undefined
            }
          />
          <RailStat
            label="Lyckandegrad"
            value={totalRuns > 0 ? formatPercent(successRate) : '—'}
            hint={avgDurationSec > 0 ? `${avgDurationSec.toFixed(1)} s avg` : undefined}
          />
          <RailStat
            label="Tokens"
            value={`${lowerBound}${formatNumber(totalTokens)}`}
            hint={`${formatNumber(totalTokensIn)} in · ${formatNumber(totalTokensOut)} ut${totalsComplete ? '' : ' · nedre gräns'}`}
          />
          <RailStat
            label="Kostnad"
            value={`${lowerBound}${formatCostUsd(totalCostUsd)}`}
            hint={totalsComplete ? 'ungefärlig' : 'nedre gräns'}
          />
          <RailStat
            label="CO₂-utsläpp"
            value={`${lowerBound || '≈ '}${formatCo2Grams(co2GramsForTokens(totalTokens))}`}
            hint="1,14 g / 400 tokens (Mistral)"
          />
          <RailStat
            label="Vatten"
            value={`${lowerBound || '≈ '}${formatWaterMl(waterMlForTokens(totalTokens))}`}
            hint="45 ml / 400 tokens (Mistral)"
          />
        </div>
      </RailSection>

      <RailSection label="Periodval">
        {(Object.keys(RANGE_DAYS) as RangeKey[]).map((r) => (
          <RailItem
            key={r}
            icon={r === range ? 'check' : 'dot'}
            iconTone={r === range ? 'brand' : 'neutral'}
            title={RANGE_LABELS[r]}
            href={aiAnalysHref('anvandning', r)}
          />
        ))}
      </RailSection>

      {hasRole(user.roles, ['admin']) && (
        <RailSection label="System">
          <RailItem
            icon="globe"
            iconTone="accent"
            title="AI-miljöpåverkan"
            meta="tokens, CO₂e och vatten per tenant"
            href={aiAnalysHref('miljo')}
          />
        </RailSection>
      )}

      <RailSection
        label="Topp verktyg"
        action={
          <Link
            href="/toolbox"
            className="text-[11px] text-foreground-subtle hover:text-foreground"
          >
            Alla
          </Link>
        }
      >
        {topToolsRail.length === 0 ? (
          <RailEmpty>Inga körningar i perioden.</RailEmpty>
        ) : (
          topToolsRail.map((row) => (
            <RailItem
              key={row.toolId}
              icon="sparkle"
              iconTone="accent"
              title={row.tool?.name || 'Borttagen agent'}
              meta={`${formatNumber(row.count)} körningar${row.cost > 0 ? ` · ${formatCostUsd(row.cost)}` : ''}`}
              href={row.tool ? `/toolbox/${row.toolId}` : undefined}
            />
          ))
        )}
      </RailSection>
    </>
  );

  const meta = (
    <span className="text-[12px] text-foreground-subtle">
      {RANGE_LABELS[range]} · {formatNumber(totalAiCalls)} AI-anrop
    </span>
  );

  const content = (
      <div className="flex flex-col gap-4">
        {truncatedSources.length > 0 && (
          <div className="rounded-2xl border border-default bg-movexum-pastell-orange p-4 text-[13px] text-movexum-morkorange">
            <div className="font-medium">
              Underlaget är större än vad som läses per sidvisning — visas som nedre gräns.
            </div>
            <div className="mt-1">
              Kapat: {truncatedSources.join(', ')}. Fördelningar per modell, yta,
              verktyg och dag bygger på de lästa raderna och är därför en{' '}
              <strong>nedre gräns</strong>.{' '}
              {totalsComplete
                ? 'Totalerna för tokens, kostnad och miljöpåverkan är ändå exakta (ur månadsrollupen ai_usage_monthly).'
                : 'Även totalerna är en nedre gräns (markerade med ≥). Välj en kortare period för exakta värden.'}
            </div>
          </div>
        )}
        {runsLoadFailed && (
          <div className="rounded-2xl border border-default bg-surface p-4 text-[13px] text-foreground-muted">
            <div className="font-medium text-foreground">
              Kunde inte ladda agentkörningar.
            </div>
            {runsLoadError && (
              <div className="mt-1 break-all font-mono text-[11px] text-foreground-subtle">
                {runsLoadError}
              </div>
            )}
          </div>
        )}

        {/* ── Diagnos (synlig för admin/incubator_lead) ───────────── */}
        <section className="rounded-2xl border border-default bg-surface p-5">
          <div className="mb-3 flex items-center justify-between">
            <h2 className="text-[14px] font-semibold text-foreground">
              Diagnos
            </h2>
            <span className="text-[11px] text-foreground-subtle">
              endast staff · hjälper felsöka tomma vyer
            </span>
          </div>
          <dl className="grid grid-cols-1 gap-2 text-[12px] md:grid-cols-2">
            <div className="flex justify-between gap-3 rounded-lg bg-canvas-subtle px-3 py-2">
              <dt className="text-foreground-muted">Tenant-id</dt>
              <dd className="font-mono text-foreground">
                {user.tenant || '(saknas)'}
              </dd>
            </div>
            <div className="flex justify-between gap-3 rounded-lg bg-canvas-subtle px-3 py-2">
              <dt className="text-foreground-muted">Roller</dt>
              <dd className="font-mono text-foreground">
                {user.roles.join(', ') || '(inga)'}
              </dd>
            </div>
            <div className="flex justify-between gap-3 rounded-lg bg-canvas-subtle px-3 py-2">
              <dt className="text-foreground-muted">tool_runs status</dt>
              <dd className="font-mono text-foreground">
                {runsLoadFailed
                  ? `FEL (${runsLoadError ?? 'okänt'})`
                  : `OK · ${runs.length} rader${runsDegraded ? ' · JS-fönstrad (created saknas)' : ''}`}
              </dd>
            </div>
            <div className="flex justify-between gap-3 rounded-lg bg-canvas-subtle px-3 py-2">
              <dt className="text-foreground-muted">ai_usage_events status</dt>
              <dd className="font-mono text-foreground">
                {eventsLoadError
                  ? `FEL (${eventsLoadError})`
                  : `OK · ${events.length} rader${eventsDegraded ? ' · JS-fönstrad (created saknas)' : ''}`}
              </dd>
            </div>
            <div className="flex justify-between gap-3 rounded-lg bg-canvas-subtle px-3 py-2">
              <dt className="text-foreground-muted">Sedan (PB-format)</dt>
              <dd className="font-mono text-foreground">{pbDate(sinceIso)}</dd>
            </div>
            <div className="flex justify-between gap-3 rounded-lg bg-canvas-subtle px-3 py-2">
              <dt className="text-foreground-muted">PB-filter</dt>
              <dd className="break-all font-mono text-foreground-subtle">
                tenant = &quot;{user.tenant}&quot;
              </dd>
            </div>
          </dl>
          {eventsLoadError &&
            eventsLoadError.includes('404') && (
              <p className="mt-3 text-[11px] text-movexum-morkorange">
                💡 ai_usage_events-collectionen saknas — kör migrationen
                (redeploy PocketBase-bilden så plockas
                1700000058_create_ai_usage_events.js upp på startup).
              </p>
            )}
          {(runsDegraded || eventsDegraded) && (
            <p className="mt-3 text-[11px] text-movexum-morkorange">
              💡 created-tidsstämplar saknas på tool_runs/ai_usage_events
              (PB v0.23 lägger inte till autodate-fälten automatiskt) —
              statistiken visas via en JS-fallback utan exakt periodfönster.
              Redeploya PocketBase så att migration
              1700000128_add_autodate_all_collections appliceras (lägger till
              fälten och backfillar tidsstämplar).
            </p>
          )}
        </section>

        {/* ── Daily trend ─────────────────────────────────────────── */}
        <section className="rounded-2xl border border-default bg-surface p-5">
          <div className="mb-3 flex items-center justify-between">
            <div>
              <h2 className="text-[14px] font-semibold text-foreground">
                Körningar per dag
              </h2>
              <p className="text-[11px] text-foreground-subtle">{days} dagar</p>
            </div>
            <span className="text-[11px] text-foreground-subtle tabular-nums">
              Topp: {formatNumber(trendMax)} / dag
            </span>
          </div>
          <div
            style={{
              display: 'grid',
              gridTemplateColumns: `repeat(${buckets.length}, 1fr)`,
              alignItems: 'end',
              gap: 2,
              height: 120
            }}
          >
            {buckets.map((b, i) => {
              const value = trend[i];
              const heightPct = trendMax > 0 ? (value / trendMax) * 100 : 0;
              return (
                <div
                  key={b.key}
                  title={`${b.key}: ${value} körningar`}
                  style={{
                    display: 'flex',
                    flexDirection: 'column',
                    justifyContent: 'flex-end'
                  }}
                >
                  <div
                    className={value > 0 ? 'bg-brand' : 'bg-canvas-muted'}
                    style={{
                      width: '100%',
                      height: `${Math.max(value > 0 ? 4 : 0, heightPct)}%`,
                      borderRadius: 3,
                      transition: 'height .2s'
                    }}
                  />
                </div>
              );
            })}
          </div>
          <div className="mt-2 flex justify-between text-[11px] text-foreground-subtle tabular-nums">
            <span>{buckets[0]?.label}</span>
            {buckets.length > 14 && (
              <span>{buckets[Math.floor(buckets.length / 2)]?.label}</span>
            )}
            <span>{buckets[buckets.length - 1]?.label}</span>
          </div>
        </section>

        {/* ── Top tools + Category mix ───────────────────────────── */}
        <div className="grid gap-4 lg:grid-cols-3">
          <section className="rounded-2xl border border-default bg-surface p-5 lg:col-span-2">
            <div className="mb-3 flex items-center justify-between">
              <h2 className="text-[14px] font-semibold text-foreground">
                Mest använda verktyg
              </h2>
              <Link
                href="/toolbox"
                className="text-[11px] text-foreground-subtle hover:text-foreground"
              >
                Till verktygslådan
              </Link>
            </div>
            {topTools.length === 0 ? (
              <div className="text-[13px] text-foreground-muted">
                Inga körningar i den här perioden.
              </div>
            ) : (
              <div className="flex flex-col gap-2.5">
                {topTools.map((row) => {
                  const max = topTools[0]?.count || 1;
                  const pct = (row.count / max) * 100;
                  return (
                    <div key={row.toolId} className="rounded-xl px-2 py-1.5">
                      <div className="mb-1 flex items-center gap-2">
                        <span className="truncate text-[13px] font-medium text-foreground">
                          {row.tool?.name || 'Borttagen agent'}
                        </span>
                        {row.tool ? (
                          <span className="rounded-md bg-canvas-muted px-1.5 py-0.5 text-[10px] uppercase tracking-wide text-foreground-subtle">
                            {toolCategoryLabels[row.tool.category]}
                          </span>
                        ) : null}
                        <span className="flex-1" />
                        <span className="text-[11px] text-foreground-subtle tabular-nums">
                          {formatNumber(row.count)} körningar
                          {row.cost > 0 ? ` · ${formatCostUsd(row.cost)}` : ''}
                          {row.failed > 0 ? ` · ${row.failed} fel` : ''}
                        </span>
                      </div>
                      <div className="h-1.5 overflow-hidden rounded bg-canvas-muted">
                        <div
                          className="h-full bg-brand"
                          style={{ width: `${pct}%` }}
                        />
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </section>

          <section className="rounded-2xl border border-default bg-surface p-5">
            <div className="mb-3 flex items-center justify-between">
              <h2 className="text-[14px] font-semibold text-foreground">Kategori</h2>
              <span className="text-[11px] text-foreground-subtle">andel</span>
            </div>
            {totalRuns === 0 ? (
              <div className="text-[13px] text-foreground-muted">Inga data.</div>
            ) : (
              <div className="flex flex-col gap-2.5">
                {(Object.keys(toolCategoryLabels) as ToolCategory[]).map((cat) => {
                  const count = runsByCategory.get(cat) || 0;
                  if (count === 0) return null;
                  const pct = (count / totalRuns) * 100;
                  return (
                    <div key={cat}>
                      <div className="mb-1 flex items-center justify-between">
                        <span className="text-[12px] font-medium text-foreground">
                          {toolCategoryLabels[cat]}
                        </span>
                        <span className="text-[11px] text-foreground-subtle tabular-nums">
                          {formatNumber(count)} · {pct.toFixed(0)}%
                        </span>
                      </div>
                      <div className="h-1.5 overflow-hidden rounded bg-canvas-muted">
                        <div
                          className="h-full bg-movexum-svart"
                          style={{ width: `${pct}%` }}
                        />
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </section>
        </div>

        {/* ── Model usage + Status breakdown ────────────────────── */}
        <div className="grid gap-4 lg:grid-cols-3">
          <section className="rounded-2xl border border-default bg-surface p-5 lg:col-span-2">
            <div className="mb-3 flex items-center justify-between">
              <h2 className="text-[14px] font-semibold text-foreground">Modell-mix</h2>
              <span className="text-[11px] text-foreground-subtle">
                kostnad per modell
              </span>
            </div>
            {modelRows.length === 0 ? (
              <div className="text-[13px] text-foreground-muted">Inga körningar.</div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-[13px]">
                  <thead>
                    <tr className="text-[10px] uppercase tracking-wider text-foreground-subtle">
                      <th className="px-2 py-1.5 text-left font-semibold">Modell</th>
                      <th className="px-2 py-1.5 text-right font-semibold">Körningar</th>
                      <th className="px-2 py-1.5 text-right font-semibold">Tokens</th>
                      <th className="px-2 py-1.5 text-right font-semibold">Kostnad</th>
                    </tr>
                  </thead>
                  <tbody>
                    {modelRows.map((row) => (
                      <tr key={row.model} className="border-t border-default">
                        <td className="px-2 py-2 font-mono text-foreground">{row.model}</td>
                        <td className="px-2 py-2 text-right tabular-nums text-foreground">
                          {formatNumber(row.count)}
                        </td>
                        <td className="px-2 py-2 text-right tabular-nums text-foreground">
                          {formatNumber(row.tokens)}
                        </td>
                        <td className="px-2 py-2 text-right font-mono tabular-nums text-foreground">
                          {formatCostUsd(row.cost)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>

          <section className="rounded-2xl border border-default bg-surface p-5">
            <h2 className="mb-3 text-[14px] font-semibold text-foreground">Status</h2>
            <p className="-mt-2 mb-3 text-[11px] text-foreground-subtle">
              endast toolbox
            </p>
            <div className="flex flex-col gap-2.5">
              {(['succeeded', 'failed', 'running', 'queued'] as ToolRunStatus[]).map(
                (status) => {
                  const count = runs.filter((r) => r.status === status).length;
                  const pct = totalRuns > 0 ? (count / totalRuns) * 100 : 0;
                  const barClass =
                    status === 'succeeded'
                      ? 'bg-movexum-svart'
                      : status === 'failed'
                        ? 'bg-movexum-orange'
                        : 'bg-movexum-svart';
                  return (
                    <div key={status}>
                      <div className="mb-1 flex items-center justify-between">
                        <span className="text-[12px] font-medium text-foreground">
                          {toolRunStatusLabels[status]}
                        </span>
                        <span className="text-[11px] text-foreground-subtle tabular-nums">
                          {formatNumber(count)}
                          {totalRuns > 0 ? ` · ${pct.toFixed(0)}%` : ''}
                        </span>
                      </div>
                      <div className="h-1.5 overflow-hidden rounded bg-canvas-muted">
                        <div className={`h-full ${barClass}`} style={{ width: `${pct}%` }} />
                      </div>
                    </div>
                  );
                }
              )}
            </div>
          </section>
        </div>

        {/* ── AI-kvalitet (explicit 👍/👎-feedback) ─────────────── */}
        <section className="rounded-2xl border border-default bg-surface p-5">
          <div className="mb-3 flex items-center justify-between">
            <div>
              <h2 className="text-[14px] font-semibold text-foreground">AI-kvalitet</h2>
              <p className="text-[11px] text-foreground-subtle">
                explicit feedback från användare · källa: tool_run_feedback
              </p>
            </div>
            <span className="text-[11px] text-foreground-subtle tabular-nums">
              {formatNumber(feedbackTotal)} betyg
            </span>
          </div>

          {feedbackTotal === 0 ? (
            <div className="text-[13px] text-foreground-muted">
              Inga betyg i perioden. Användare kan ge 👍/👎 på AI-svar i
              resultatvyn — signalen driver promptförbättringar och är vår
              post-market monitoring (EU AI Act art. 72).
              {feedbackLoadError && feedbackLoadError.includes('404') && (
                <p className="mt-3 text-[11px] text-movexum-morkorange dark:text-movexum-pastell-orange">
                  💡 tool_run_feedback-collectionen saknas — kör migrationen
                  (redeploy PocketBase så plockas
                  1700000070_create_tool_run_feedback.js upp på startup).
                </p>
              )}
            </div>
          ) : (
            <>
              <div className="mb-4 grid grid-cols-2 gap-2 text-[12px] md:grid-cols-4">
                <div className="rounded-lg bg-canvas-subtle px-3 py-2">
                  <div className="text-foreground-subtle">Totalt</div>
                  <div className="text-[18px] font-semibold tabular-nums text-foreground">
                    {formatNumber(feedbackTotal)}
                  </div>
                </div>
                <div className="rounded-lg bg-canvas-subtle px-3 py-2">
                  <div className="text-foreground-subtle">👍 Bra</div>
                  <div className="text-[18px] font-semibold tabular-nums text-foreground">
                    {formatNumber(feedbackUp)}
                  </div>
                </div>
                <div className="rounded-lg bg-canvas-subtle px-3 py-2">
                  <div className="text-foreground-subtle">👎 Dåligt</div>
                  <div className="text-[18px] font-semibold tabular-nums text-foreground">
                    {formatNumber(feedbackDown)}
                  </div>
                </div>
                <div className="rounded-lg bg-canvas-subtle px-3 py-2">
                  <div className="text-foreground-subtle">👎-rate</div>
                  <div className="text-[18px] font-semibold tabular-nums text-foreground">
                    {formatPercent(downRate)}
                  </div>
                </div>
              </div>

              <div className="grid gap-4 lg:grid-cols-2">
                {/* Per verktyg */}
                <div>
                  <h3 className="mb-2 text-[12px] font-semibold uppercase tracking-wide text-foreground-subtle">
                    Per verktyg
                  </h3>
                  <div className="flex flex-col gap-2.5">
                    {feedbackToolRows.map((row) => (
                      <div key={row.toolId}>
                        <div className="mb-1 flex items-center justify-between gap-2">
                          <span className="truncate text-[13px] font-medium text-foreground">
                            {row.tool?.name || 'Connector / borttagen agent'}
                          </span>
                          <span className="text-[11px] text-foreground-subtle tabular-nums">
                            👍 {row.up} · 👎 {row.down} · {formatPercent(row.downRate)}
                          </span>
                        </div>
                        <div className="h-1.5 overflow-hidden rounded bg-canvas-muted">
                          <div
                            className="h-full bg-movexum-orange"
                            style={{ width: `${row.downRate * 100}%` }}
                          />
                        </div>
                      </div>
                    ))}
                  </div>
                </div>

                {/* Review-kö: senaste 👎 */}
                <div>
                  <h3 className="mb-2 text-[12px] font-semibold uppercase tracking-wide text-foreground-subtle">
                    Senaste 👎 (review-kö)
                  </h3>
                  {recentDowns.length === 0 ? (
                    <div className="text-[13px] text-foreground-muted">
                      Inga 👎 i perioden. 🎉
                    </div>
                  ) : (
                    <ul className="flex flex-col gap-2">
                      {recentDowns.map((f) => (
                        <li
                          key={f.id}
                          className="rounded-xl border border-default bg-canvas-subtle px-3 py-2"
                        >
                          <div className="flex items-center justify-between gap-2">
                            <Link
                              href={`/toolbox/runs/${f.tool_run}`}
                              className="truncate text-[12px] font-medium text-link hover:underline"
                            >
                              {toolById.get(f.tool || '')?.name || 'Agentkörning'}
                            </Link>
                            <span className="shrink-0 text-[10px] text-foreground-subtle tabular-nums">
                              {new Date(f.created).toLocaleDateString('sv-SE')}
                            </span>
                          </div>
                          <p className="mt-0.5 text-[12px] text-foreground-muted">
                            {f.reason
                              ? f.reason
                              : 'Ingen orsak angiven.'}
                          </p>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              </div>
            </>
          )}
        </section>

        {/* ── Svar i chatten (tumme upp/ned, § 9.10) ───────────── */}
        <section className="rounded-2xl border border-default bg-surface p-5">
          <div className="mb-3 flex items-center justify-between">
            <div>
              <h2 className="text-[14px] font-semibold text-foreground">Svar i chatten</h2>
              <p className="text-[11px] text-foreground-subtle">
                tumme upp och tumme ned från användarna · källa: chat_feedback
              </p>
            </div>
            <span className="text-[11px] text-foreground-subtle tabular-nums">
              {formatNumber(chatQuality.total)} betyg
            </span>
          </div>

          {chatQuality.total === 0 ? (
            <div className="text-[13px] text-foreground-muted">
              Inga betyg i perioden. Under varje svar i chatten finns tumme upp och
              tumme ned. Samtalen är privata — här visas bara betyget, en frivillig
              kommentar, modellen som svarade och vald agent.
              {chatFeedbackMissing && (
                <p className="mt-3 text-[11px] text-movexum-morkorange dark:text-movexum-pastell-orange">
                  Kollektionen chat_feedback saknas i databasen — kör &quot;Sync
                  PocketBase&quot; (migration 1700000234).
                </p>
              )}
            </div>
          ) : (
            <>
              <div className="mb-4 grid grid-cols-2 gap-2 text-[12px] md:grid-cols-4">
                <div className="rounded-lg bg-canvas-subtle px-3 py-2">
                  <div className="text-foreground-subtle">Totalt</div>
                  <div className="text-[18px] font-semibold tabular-nums text-foreground">
                    {formatNumber(chatQuality.total)}
                  </div>
                </div>
                <div className="rounded-lg bg-canvas-subtle px-3 py-2">
                  <div className="text-foreground-subtle">Tumme upp</div>
                  <div className="text-[18px] font-semibold tabular-nums text-foreground">
                    {formatNumber(chatQuality.up)}
                  </div>
                </div>
                <div className="rounded-lg bg-canvas-subtle px-3 py-2">
                  <div className="text-foreground-subtle">Tumme ned</div>
                  <div className="text-[18px] font-semibold tabular-nums text-foreground">
                    {formatNumber(chatQuality.down)}
                  </div>
                </div>
                <div className="rounded-lg bg-canvas-subtle px-3 py-2">
                  <div className="text-foreground-subtle">Andel tumme ned</div>
                  <div className="text-[18px] font-semibold tabular-nums text-foreground">
                    {formatPercent(chatQuality.downRate)}
                  </div>
                </div>
              </div>

              <div className="grid gap-4 lg:grid-cols-2">
                <div className="flex flex-col gap-4">
                  {(
                    [
                      {
                        title: 'Per modell',
                        groups: chatQuality.byModel,
                        label: (key: string) => key || 'Okänd modell'
                      },
                      {
                        title: 'Per agent',
                        groups: chatQuality.byAgent,
                        label: (key: string) =>
                          key ? toolById.get(key)?.name || 'Borttagen agent' : 'Utan agent'
                      }
                    ] as const
                  ).map((block) => (
                    <div key={block.title}>
                      <h3 className="mb-2 text-[12px] font-semibold uppercase tracking-wide text-foreground-subtle">
                        {block.title}
                      </h3>
                      <div className="flex flex-col gap-2.5">
                        {block.groups.map((row) => (
                          <div key={row.key || '—'}>
                            <div className="mb-1 flex items-center justify-between gap-2">
                              <span className="truncate text-[13px] font-medium text-foreground">
                                {block.label(row.key)}
                              </span>
                              <span className="text-[11px] text-foreground-subtle tabular-nums">
                                {row.up} upp · {row.down} ned · {formatPercent(row.downRate)}
                              </span>
                            </div>
                            <div className="h-1.5 overflow-hidden rounded bg-canvas-muted">
                              <div
                                className="h-full bg-movexum-orange"
                                style={{ width: `${row.downRate * 100}%` }}
                              />
                            </div>
                          </div>
                        ))}
                      </div>
                    </div>
                  ))}
                </div>

                {/* Senaste tumme ned — samtalet visas aldrig, bara kommentaren. */}
                <div>
                  <h3 className="mb-2 text-[12px] font-semibold uppercase tracking-wide text-foreground-subtle">
                    Senaste tumme ned
                  </h3>
                  {chatRecentDowns.length === 0 ? (
                    <div className="text-[13px] text-foreground-muted">Ingen tumme ned i perioden.</div>
                  ) : (
                    <ul className="flex flex-col gap-2">
                      {chatRecentDowns.map((f) => (
                        <li
                          key={f.id}
                          className="rounded-xl border border-default bg-canvas-subtle px-3 py-2"
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="truncate text-[12px] font-medium text-foreground">
                              {f.agent ? toolById.get(f.agent)?.name || 'Borttagen agent' : 'Chatten'}
                              {f.model ? ` · ${f.model}` : ''}
                            </span>
                            <span className="shrink-0 text-[10px] text-foreground-subtle tabular-nums">
                              {new Date(f.created).toLocaleDateString('sv-SE', {
                                timeZone: 'Europe/Stockholm'
                              })}
                            </span>
                          </div>
                          <p className="mt-0.5 whitespace-pre-line text-[12px] text-foreground-muted">
                            {f.reason ? f.reason : 'Ingen kommentar.'}
                          </p>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              </div>
            </>
          )}
        </section>

        {/* ── Per yta (dashboard-chatt vs toolbox vs workshop) ─── */}
        <section className="rounded-2xl border border-default bg-surface p-5">
          <div className="mb-3 flex items-center justify-between">
            <div>
              <h2 className="text-[14px] font-semibold text-foreground">Per yta</h2>
              <p className="text-[11px] text-foreground-subtle">
                var AI-anropen sker · källa: ai_usage_events
              </p>
            </div>
            <span className="text-[11px] text-foreground-subtle tabular-nums">
              {formatNumber(events.length)} anrop
            </span>
          </div>
          {surfaceRows.length === 0 ? (
            <div className="text-[13px] text-foreground-muted">
              Inga AI-anrop loggade i perioden. Kör en agent eller skicka ett
              chatt-meddelande för att börja samla data.
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-[13px]">
                <thead>
                  <tr className="text-[10px] uppercase tracking-wider text-foreground-subtle">
                    <th className="px-2 py-1.5 text-left font-semibold">Yta</th>
                    <th className="px-2 py-1.5 text-right font-semibold">Anrop</th>
                    <th className="px-2 py-1.5 text-right font-semibold">Andel</th>
                    <th className="px-2 py-1.5 text-right font-semibold">Tokens</th>
                    <th className="px-2 py-1.5 text-right font-semibold">Kostnad</th>
                  </tr>
                </thead>
                <tbody>
                  {surfaceRows.map((row) => {
                    const pct = (row.count / surfaceCountTotal) * 100;
                    return (
                      <tr key={row.surface} className="border-t border-default">
                        <td className="px-2 py-2 text-foreground">
                          {SURFACE_LABELS[row.surface]}
                        </td>
                        <td className="px-2 py-2 text-right tabular-nums text-foreground">
                          {formatNumber(row.count)}
                        </td>
                        <td className="px-2 py-2 text-right tabular-nums text-foreground-subtle">
                          {pct.toFixed(0)}%
                        </td>
                        <td className="px-2 py-2 text-right tabular-nums text-foreground">
                          {formatNumber(row.tokens)}
                        </td>
                        <td className="px-2 py-2 text-right font-mono tabular-nums text-foreground">
                          {formatCostUsd(row.cost)}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </section>

        {/* ── Top users + Role attribution ──────────────────────── */}
        <div className="grid gap-4 lg:grid-cols-2">
          <section className="rounded-2xl border border-default bg-surface p-5">
            <div className="mb-3 flex items-center justify-between">
              <h2 className="text-[14px] font-semibold text-foreground">
                Mest aktiva användare
              </h2>
              <span className="text-[11px] text-foreground-subtle">topp 8</span>
            </div>
            {topUsers.length === 0 ? (
              <div className="text-[13px] text-foreground-muted">
                Inga körningar i den här perioden.
              </div>
            ) : (
              <div className="flex flex-col gap-1.5">
                {topUsers.map((u) => (
                  <div
                    key={u.userId}
                    className="flex items-center gap-2 rounded-xl bg-canvas-subtle px-3 py-2"
                  >
                    <span className="flex-1 truncate text-[13px] font-medium text-foreground">
                      {u.name}
                    </span>
                    {u.roles.slice(0, 2).map((r) => (
                      <span
                        key={r}
                        className="rounded-md bg-canvas-muted px-1.5 py-0.5 text-[10px] uppercase tracking-wide text-foreground-subtle"
                      >
                        {ROLE_LABELS[r] || r}
                      </span>
                    ))}
                    <span className="text-[11px] tabular-nums text-foreground-subtle">
                      {formatNumber(u.count)}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </section>

          <section className="rounded-2xl border border-default bg-surface p-5">
            <div className="mb-3 flex items-center justify-between">
              <h2 className="text-[14px] font-semibold text-foreground">Per roll</h2>
              <span className="text-[11px] text-foreground-subtle">
                primär roll / körning
              </span>
            </div>
            {roleRows.length === 0 ? (
              <div className="text-[13px] text-foreground-muted">Ingen rolldata.</div>
            ) : (
              <div className="flex flex-col gap-2.5">
                {roleRows.map((row) => {
                  const pct = totalRuns > 0 ? (row.count / totalRuns) * 100 : 0;
                  const label = ROLE_LABELS[row.role as Role] || row.role;
                  return (
                    <div key={row.role}>
                      <div className="mb-1 flex items-center justify-between">
                        <span className="text-[12px] font-medium text-foreground">
                          {label}
                        </span>
                        <span className="text-[11px] text-foreground-subtle tabular-nums">
                          {formatNumber(row.count)} · {pct.toFixed(0)}%
                        </span>
                      </div>
                      <div className="h-1.5 overflow-hidden rounded bg-canvas-muted">
                        <div className="h-full bg-brand" style={{ width: `${pct}%` }} />
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </section>
        </div>

        {/* ── Module adoption ─────────────────────────────────────── */}
        <section className="rounded-2xl border border-default bg-surface p-5">
          <div className="mb-3 flex items-center justify-between">
            <div>
              <h2 className="text-[14px] font-semibold text-foreground">
                Modul-adoption
              </h2>
              <p className="text-[11px] text-foreground-subtle">
                aktiviteter i perioden
              </p>
            </div>
            <span className="text-[11px] text-foreground-subtle tabular-nums">
              {formatNumber(distinctActiveStartups)} aktiva bolag
            </span>
          </div>
          <div className="grid gap-3 md:grid-cols-3">
            {moduleStats.map((m) => {
              const share =
                totalActivities > 0 ? (m.activityCount / totalActivities) * 100 : 0;
              return (
                <div
                  key={m.module}
                  className="rounded-xl border border-default bg-canvas-subtle p-4"
                >
                  <div className="text-[10px] font-semibold uppercase tracking-wider text-foreground-subtle">
                    {m.label}
                  </div>
                  <div className="mt-1 text-2xl font-semibold tabular-nums text-foreground">
                    {formatNumber(m.activityCount)}
                  </div>
                  <div className="mt-1 text-[11px] text-foreground-subtle tabular-nums">
                    {formatNumber(m.distinctStartups)} bolag · {share.toFixed(0)}% av flödet
                  </div>
                  <div className="mt-3 h-1.5 overflow-hidden rounded bg-canvas-muted">
                    <div
                      className="h-full bg-movexum-svart"
                      style={{ width: `${share}%` }}
                    />
                  </div>
                </div>
              );
            })}
          </div>
        </section>
      </div>
  );

  return { content, rail, meta };
}
