import 'server-only';
import type PocketBase from 'pocketbase';
import {
  buildEventChecklist,
  normalizeEventRsvpSettings,
  planEventFollowups,
  stockholmDateKey,
  summarizeEventChecklist,
  type EventChecklistCampaignLike,
  type EventChecklistStep,
  type EventChecklistSummary,
  type EventChecklistSurveyLike,
  type EventChecklistTarget,
  type EventRule,
  type ExistingFollowupTask
} from '@platform/shared';
import type { Actor } from '@/lib/core/write';
import { getRecordInTenant } from '@/lib/core/write/helpers';
import { followupSchemaError, syncFollowupTasks, type FollowupSyncCounts } from '@/lib/followups/sync';
import { chunk } from '@/lib/read-scaling';
import { ensureEventRules, listEventRulesStrict } from './rules';

/**
 * Eventchecklistan (CLAUDE.md § 73) — IO-skalet över den rena modellen i
 * `@platform/shared/event-checklist.ts` och den generiska synken (§ 40).
 *
 * Underlaget per event är det plattformen redan vet: utskick kopplade till
 * eventet (`email_campaigns.event`, § 55), utvärderingar (`surveys`
 * link_kind=event, § 47.4), inbjudna rader i deltagarlistan och de
 * regelgenererade korten (`tasks` link_kind=event + rule_key). Allt läses med
 * anroparens token (RLS § 21) — bara antal/tidsstämplar, aldrig mottagare.
 *
 * Synken skapar/flyttar/auto-stänger korten (idempotent via `tasks.rule_key`,
 * prefix `ev:`), länkar dem via `tasks.event` och sätter ALDRIG `startup`
 * (§ 40.2). Ägare av nya kort = eventets ansvarige (`owner`), annars aktören.
 */

export const EVENT_SCHEMA_HINT = 'migration 1700000243 (event_rules) och 1700000152 (tasks.rule_key)';

/** Fält synken och checklistan behöver av ett event. */
export const EVENT_CHECKLIST_FIELDS =
  'id,tenant,name,type,status,starts_at,ends_at,completed_at,reminder_unanswered_sent_at,reminder_confirmed_sent_at,rsvp_settings,owner';

export interface EventChecklistEventRow {
  id: string;
  tenant: string;
  name: string;
  type?: string;
  status?: string;
  starts_at: string;
  ends_at?: string;
  completed_at?: string;
  reminder_unanswered_sent_at?: string;
  reminder_confirmed_sent_at?: string;
  rsvp_settings?: unknown;
  owner?: string;
}

interface TaskRow extends ExistingFollowupTask {
  event?: string;
}

interface CampaignRow extends EventChecklistCampaignLike {
  event?: string;
}

interface SurveyRow extends EventChecklistSurveyLike {
  link_id?: string;
}

export interface ChecklistContext {
  campaigns: Map<string, CampaignRow[]>;
  surveys: Map<string, SurveyRow[]>;
  invited: Map<string, number>;
  tasks: Map<string, TaskRow[]>;
  /** PII-fritt läsfel — när underlaget inte gick att läsa synkas inget. */
  error?: string;
}

const ID_CHUNK = 40;

function idsFilter(pb: PocketBase, field: string, ids: readonly string[], prefix: string, params: Record<string, unknown>): string {
  const clause = ids.map((_, i) => `${field} = {:${prefix}${i}}`).join(' || ');
  ids.forEach((id, i) => (params[`${prefix}${i}`] = id));
  return `(${clause})`;
}

async function listByEvent<T extends object>(
  pb: PocketBase,
  collection: string,
  tenantId: string,
  eventField: string,
  eventIds: readonly string[],
  fields: string,
  extra?: string
): Promise<T[]> {
  const out: T[] = [];
  for (const group of chunk(eventIds, ID_CHUNK)) {
    const params: Record<string, unknown> = { t: tenantId };
    const filter = pb.filter(
      `tenant = {:t} && ${idsFilter(pb, eventField, group, 'e', params)}${extra ? ` && ${extra}` : ''}`,
      params
    );
    const rows = await pb.collection(collection).getFullList<T>({ filter, fields, batch: 500 });
    out.push(...rows);
  }
  return out;
}

function groupBy<T>(rows: readonly T[], key: (r: T) => string | undefined): Map<string, T[]> {
  const m = new Map<string, T[]>();
  for (const r of rows) {
    const k = key(r);
    if (!k) continue;
    const list = m.get(k);
    if (list) list.push(r);
    else m.set(k, [r]);
  }
  return m;
}

/** Underlaget för ett eller flera event i ett svep. */
export async function loadChecklistContext(pb: PocketBase, tenantId: string, eventIds: readonly string[]): Promise<ChecklistContext> {
  const ctx: ChecklistContext = { campaigns: new Map(), surveys: new Map(), invited: new Map(), tasks: new Map() };
  if (eventIds.length === 0) return ctx;
  const ids = Array.from(new Set(eventIds));
  try {
    const [campaigns, surveys, invited, tasks] = await Promise.all([
      listByEvent<CampaignRow>(pb, 'email_campaigns', tenantId, 'event', ids, 'id,event,template_key,status,sent_at,send_at'),
      listByEvent<SurveyRow>(pb, 'surveys', tenantId, 'link_id', ids, 'id,link_id,is_template,sent_at,send_at', 'link_kind = "event"'),
      listByEvent<{ event?: string }>(
        pb,
        'event_signups',
        tenantId,
        'event',
        ids,
        'id,event',
        '(invite_sent_at != "" || stage = "invited" || stage = "declined")'
      ),
      listByEvent<TaskRow>(pb, 'tasks', tenantId, 'event', ids, 'id,event,rule_key,status,due_at,description', 'rule_key != ""')
    ]);
    ctx.campaigns = groupBy(campaigns, (c) => c.event);
    ctx.surveys = groupBy(surveys, (s) => s.link_id);
    for (const row of invited) {
      if (!row.event) continue;
      ctx.invited.set(row.event, (ctx.invited.get(row.event) ?? 0) + 1);
    }
    ctx.tasks = groupBy(tasks, (t) => t.event);
  } catch (err) {
    console.warn('[events] checklist context read failed', { tenant: tenantId, events: ids.length, error: err instanceof Error ? err.message : err });
    ctx.error = 'Underlaget till checklistan kunde inte läsas (utskick, enkäter eller uppgifter).';
  }
  return ctx;
}

export function checklistTarget(event: EventChecklistEventRow, ctx: ChecklistContext): EventChecklistTarget {
  const rsvp = normalizeEventRsvpSettings(event.rsvp_settings);
  return {
    event: {
      id: event.id,
      name: event.name,
      type: event.type ?? null,
      status: event.status ?? null,
      starts_at: event.starts_at,
      ends_at: event.ends_at ?? null,
      completed_at: event.completed_at ?? null,
      reminder_unanswered_sent_at: event.reminder_unanswered_sent_at ?? null,
      reminder_confirmed_sent_at: event.reminder_confirmed_sent_at ?? null,
      remind_unanswered_days: rsvp.remind_unanswered_days,
      remind_confirmed_days: rsvp.remind_confirmed_days
    },
    campaigns: ctx.campaigns.get(event.id) ?? [],
    surveys: ctx.surveys.get(event.id) ?? [],
    invitedCount: ctx.invited.get(event.id) ?? 0
  };
}

export interface EventChecklistSyncResult extends FollowupSyncCounts {
  eventId: string;
}

/**
 * Synkar korten för ett event mot planen. `ctx` och `rules` kan skickas in
 * när många event synkas i följd (listan); annars läses de här.
 */
export async function syncEventChecklist(
  pb: PocketBase,
  actor: Actor,
  event: EventChecklistEventRow,
  opts: { rules?: readonly EventRule[]; ctx?: ChecklistContext } = {}
): Promise<EventChecklistSyncResult> {
  let rules: readonly EventRule[];
  try {
    rules = opts.rules ?? (await ensureEventRules(pb, actor.tenant, actor));
  } catch (err) {
    console.warn('[events] checklist sync: could not read rules', { tenant: actor.tenant, eventId: event.id, error: err instanceof Error ? err.message : err });
    return { eventId: event.id, created: 0, updated: 0, resolved: 0, error: 'Eventrutinerna kunde inte läsas — synken hoppades över.' };
  }
  const ctx = opts.ctx ?? (await loadChecklistContext(pb, actor.tenant, [event.id]));
  if (ctx.error) return { eventId: event.id, created: 0, updated: 0, resolved: 0, error: ctx.error };
  const counts = await syncFollowupTasks(pb, actor, {
    plan: planEventFollowups({ targets: [checklistTarget(event, ctx)], rules }),
    existing: ctx.tasks.get(event.id) ?? [],
    linkKind: 'event',
    linkFields: (w) => ({ event: w.eventId }),
    owner: event.owner || actor.id,
    requiredFields: ['event'],
    schemaHint: EVENT_SCHEMA_HINT,
    audit: { collection: 'event_followups', recordId: event.id, context: { event_name: event.name } }
  });
  return { eventId: event.id, ...counts };
}

/** Synk för ett event-id (actions efter skapa/ändra). Tenant-verifierad läsning. */
export async function syncEventChecklistById(pb: PocketBase, actor: Actor, eventId: string): Promise<EventChecklistSyncResult> {
  const event = await getRecordInTenant<EventChecklistEventRow>(pb, actor, 'incubator_events', eventId, EVENT_CHECKLIST_FIELDS);
  if (!event) return { eventId, created: 0, updated: 0, resolved: 0, error: 'Eventet hittades inte.' };
  return syncEventChecklist(pb, actor, event);
}

/** Fönstret för lazy synk på listan: kommande event + de 30 senaste dagarna. */
export const CHECKLIST_SYNC_PAST_DAYS = 30;
export const CHECKLIST_SYNC_MAX_EVENTS = 60;

export function eventsToSync<T extends EventChecklistEventRow>(events: readonly T[], now = new Date()): T[] {
  const cutoff = now.getTime() - CHECKLIST_SYNC_PAST_DAYS * 86_400_000;
  return events
    .filter((e) => {
      const end = Date.parse((e.ends_at || e.starts_at || '').replace(' ', 'T'));
      return !Number.isFinite(end) || end >= cutoff;
    })
    .slice(0, CHECKLIST_SYNC_MAX_EVENTS);
}

export interface EventChecklistView {
  steps: EventChecklistStep[];
  summary: EventChecklistSummary;
  /** PII-fritt läs-/synkfel att visa som banner. */
  error?: string;
  /** Rutinerna saknas (ingen regel) — visa var de sätts. */
  rulesMissing: boolean;
}

/**
 * Checklistor för flera event. Personal: synkar först (fail-soft), sedan
 * byggs vyn ur planen + korten. Observer: bara läsning.
 */
export async function loadEventChecklists(
  pb: PocketBase,
  actor: Actor,
  events: readonly EventChecklistEventRow[],
  opts: { sync: boolean; now?: Date } = { sync: true }
): Promise<Map<string, EventChecklistView>> {
  const now = opts.now ?? new Date();
  const out = new Map<string, EventChecklistView>();
  if (events.length === 0) return out;
  let rules: readonly EventRule[] = [];
  let rulesError: string | undefined;
  try {
    rules = opts.sync ? await ensureEventRules(pb, actor.tenant, actor) : await listEventRulesStrict(pb, actor.tenant);
  } catch (err) {
    console.warn('[events] checklist: could not read rules', { tenant: actor.tenant, error: err instanceof Error ? err.message : err });
    rulesError = 'Eventrutinerna kunde inte läsas — checklistan visas inte.';
  }
  const ids = events.map((e) => e.id);
  let ctx = await loadChecklistContext(pb, actor.tenant, ids);
  let syncError: string | undefined;
  if (opts.sync && !rulesError && !ctx.error) {
    const schemaError = followupSchemaError(EVENT_SCHEMA_HINT);
    let changed = false;
    for (const e of eventsToSync(events, now)) {
      const res = await syncEventChecklist(pb, actor, e, { rules, ctx });
      if (res.created + res.updated + res.resolved > 0) changed = true;
      if (res.error) {
        syncError = res.error;
        if (res.error.includes(schemaError)) break;
      }
    }
    // Korten lästes före synken — läs om dem så vyn visar det som faktiskt finns.
    if (changed) ctx = await loadChecklistContext(pb, actor.tenant, ids);
  }
  const today = stockholmDateKey(now);
  for (const e of events) {
    const steps = rulesError ? [] : buildEventChecklist({ target: checklistTarget(e, ctx), rules, tasks: ctx.tasks.get(e.id) ?? [], today });
    out.set(e.id, {
      steps,
      summary: summarizeEventChecklist(steps),
      error: rulesError ?? ctx.error ?? syncError,
      rulesMissing: !rulesError && rules.length === 0
    });
  }
  return out;
}

export async function loadEventChecklist(
  pb: PocketBase,
  actor: Actor,
  event: EventChecklistEventRow,
  opts: { sync: boolean; now?: Date } = { sync: true }
): Promise<EventChecklistView> {
  const map = await loadEventChecklists(pb, actor, [event], opts);
  return map.get(event.id) ?? { steps: [], summary: summarizeEventChecklist([]), rulesMissing: true };
}

/** Raderar eventets regelgenererade kort (eventet tas bort — korten vore föräldralösa). */
export async function deleteEventChecklistTasks(pb: PocketBase, tenantId: string, eventId: string): Promise<number> {
  let rows: Array<{ id: string }> = [];
  try {
    rows = await pb.collection('tasks').getFullList<{ id: string }>({
      filter: pb.filter('tenant = {:t} && event = {:e} && rule_key != ""', { t: tenantId, e: eventId }),
      fields: 'id',
      batch: 500
    });
  } catch {
    return 0;
  }
  let n = 0;
  for (const r of rows) {
    try {
      await pb.collection('tasks').delete(r.id);
      n++;
    } catch {
      /* fail-soft */
    }
  }
  return n;
}
