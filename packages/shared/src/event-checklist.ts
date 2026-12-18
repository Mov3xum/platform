/**
 * Eventchecklistan — kommunikationsstegen kring ett event som regler
 * (CLAUDE.md § 73). Tredje adaptern till den generiska uppföljningsmotorn
 * (§ 40): "`offset_days` från ett ANKARE (eventets start/slut, första
 * inbjudan) ska uppgiften `task_title` finnas, så länge ett VILLKOR gäller".
 * Villkoren läser det plattformen redan vet om eventet — utskick från
 * kampanjmotorn (§ 55), automatiska påminnelser (§ 55.11), kopplad
 * utvärdering (§ 47) och utfallet mot målen (§ 53.4) — så ett steg stängs av
 * sig självt när det är gjort. Steg som plattformen inte kan se (körschema,
 * inlägg) har villkoret `always` och stängs av en människa.
 *
 * Varje regel bär dessutom en **åtgärd** (`action`) som säger vilken knapp
 * steget får i gränssnittet: skapa inbjudan, öppna chatten med rätt agent,
 * öppna incheckningen … Knappen gör aldrig något av sig själv — den öppnar
 * rätt yta (§ 65.2: ingenting skickas utan ett mänskligt klick).
 *
 * Ren, IO-fri, enhetstestad (`event-checklist.test.ts`). Ingen AI-inferens →
 * riskklass n/a (EU AI Act art. 11).
 */

import {
  FOLLOWUP_OPEN_STATUSES,
  FOLLOWUP_REPEATS,
  FOLLOWUP_REPEAT_LABELS,
  FOLLOWUP_TASK_KINDS,
  planFollowups,
  validateFollowupRuleBase,
  type ExistingFollowupTask,
  type FollowupAdapter,
  type FollowupPlan,
  type FollowupRepeat,
  type FollowupRuleBase,
  type PlannedFollowupItem
} from './followup-rules';
import { EVENT_TYPE_LABEL, isEventType } from './event-participants';
import { stockholmDateKey } from './event-time';
import { compareDateOnly, daysBetween } from './date-only';
import type { EventType } from './index';

// ─── Vokabulär ──────────────────────────────────────────────────────────────

/** Ankare — vad `offset_days` räknas från. */
export const EVENT_RULE_ANCHORS = ['event_start', 'event_end', 'invite_sent'] as const;
export type EventRuleAnchor = (typeof EVENT_RULE_ANCHORS)[number];

export const EVENT_RULE_ANCHOR_LABELS: Record<EventRuleAnchor, string> = {
  event_start: 'Eventets start',
  event_end: 'Eventets slut',
  invite_sent: 'Första inbjudan skickad'
};

/**
 * Villkor som håller steget öppet. Allt utom `always` läses ur data
 * plattformen redan har; `always` stängs av en människa (Markera klar).
 */
export const EVENT_RULE_CONDITIONS = [
  'always',
  'save_the_date_not_sent',
  'invite_not_sent',
  'reminder_not_sent',
  'no_evaluation',
  'thank_you_not_sent',
  'not_completed'
] as const;
export type EventRuleCondition = (typeof EVENT_RULE_CONDITIONS)[number];

export const EVENT_RULE_CONDITION_LABELS: Record<EventRuleCondition, string> = {
  always: 'Tills någon markerar steget klart',
  save_the_date_not_sent: 'Så länge inget save the date gått ut',
  invite_not_sent: 'Så länge ingen inbjudan gått ut',
  reminder_not_sent: 'Så länge ingen påminnelse gått ut',
  no_evaluation: 'Så länge ingen utvärdering är kopplad',
  thank_you_not_sent: 'Så länge tack & utvärdering inte gått ut',
  not_completed: 'Så länge eventet inte markerats genomfört'
};

/** Vad knappen på steget gör — öppnar rätt yta, skickar aldrig själv. */
export const EVENT_RULE_ACTIONS = [
  'none',
  'save_the_date',
  'invite',
  'reminder',
  'confirmed_reminder',
  'program',
  'evaluation',
  'checkin',
  'thank_you',
  'post',
  'outcome'
] as const;
export type EventRuleAction = (typeof EVENT_RULE_ACTIONS)[number];

export const EVENT_RULE_ACTION_LABELS: Record<EventRuleAction, string> = {
  none: 'Ingen knapp',
  save_the_date: 'Skapa save the date (utskick)',
  invite: 'Skapa inbjudan (utskick)',
  reminder: 'Påminn dem som inte svarat (utskick)',
  confirmed_reminder: '"Vi ses snart" till anmälda (utskick)',
  program: 'Skriv körschema i chatten',
  evaluation: 'Koppla en utvärdering',
  checkin: 'Öppna incheckningen',
  thank_you: 'Tack & utvärdering till närvarande (utskick)',
  post: 'Skriv inlägg i chatten',
  outcome: 'Markera genomfört mot målen'
};

/** Knappens text på steget. */
export const EVENT_RULE_ACTION_BUTTON: Record<EventRuleAction, string> = {
  none: '',
  save_the_date: 'Skapa save the date',
  invite: 'Skapa inbjudan',
  reminder: 'Skapa påminnelse',
  confirmed_reminder: 'Skapa "Vi ses snart"',
  program: 'Skriv körschema',
  evaluation: 'Koppla utvärdering',
  checkin: 'Öppna incheckningen',
  thank_you: 'Skapa tack & utvärdering',
  post: 'Skriv inlägg',
  outcome: 'Till målen'
};

/** Kampanjmall per åtgärd (§ 55.3) — de åtgärder som startar ett utskick. */
export const EVENT_ACTION_CAMPAIGN: Partial<Record<EventRuleAction, { templateKey: string; eventGroup?: string }>> = {
  save_the_date: { templateKey: 'save_the_date' },
  invite: { templateKey: 'event_invite' },
  reminder: { templateKey: 'reminder', eventGroup: 'unanswered' },
  confirmed_reminder: { templateKey: 'confirmed_reminder', eventGroup: 'confirmed' },
  thank_you: { templateKey: 'thank_you', eventGroup: 'attended' }
};

export const EVENT_RULE_REPEATS = FOLLOWUP_REPEATS;
export const EVENT_RULE_REPEAT_LABELS: Record<FollowupRepeat, string> = FOLLOWUP_REPEAT_LABELS;
export const EVENT_RULE_TASK_KINDS = FOLLOWUP_TASK_KINDS;

// ─── Regeln ─────────────────────────────────────────────────────────────────

export interface EventRule extends FollowupRuleBase {
  name: string;
  /** Tom = gäller alla eventtyper; satt = bara denna (`incubator_events.type`). */
  event_type?: EventType | null;
  anchor: EventRuleAnchor;
  condition: EventRuleCondition;
  action: EventRuleAction;
  /** Mall med {{event}}, {{date}}, {{type}}. */
  task_title: string;
}

export type EventRuleInput = Omit<EventRule, 'id'>;

export function validateEventRuleInput(
  raw: Partial<Record<keyof EventRuleInput, unknown>>
): { ok: true; value: EventRuleInput } | { ok: false; error: string } {
  const base = validateFollowupRuleBase(raw);
  if (!base.ok) return base;
  const anchor = String(raw.anchor ?? '');
  if (!(EVENT_RULE_ANCHORS as readonly string[]).includes(anchor)) {
    return { ok: false, error: `Ogiltigt ankare. Giltiga: ${EVENT_RULE_ANCHORS.join(', ')}.` };
  }
  const condition = String(raw.condition ?? 'always');
  if (!(EVENT_RULE_CONDITIONS as readonly string[]).includes(condition)) {
    return { ok: false, error: `Ogiltigt villkor. Giltiga: ${EVENT_RULE_CONDITIONS.join(', ')}.` };
  }
  const action = String(raw.action ?? 'none');
  if (!(EVENT_RULE_ACTIONS as readonly string[]).includes(action)) {
    return { ok: false, error: `Ogiltig åtgärd. Giltiga: ${EVENT_RULE_ACTIONS.join(', ')}.` };
  }
  const typeRaw = raw.event_type === undefined || raw.event_type === null ? '' : String(raw.event_type).trim();
  if (typeRaw && !isEventType(typeRaw)) {
    return { ok: false, error: 'Ogiltig eventtyp.' };
  }
  return {
    ok: true,
    value: {
      ...base.value,
      event_type: typeRaw ? (typeRaw as EventType) : null,
      anchor: anchor as EventRuleAnchor,
      condition: condition as EventRuleCondition,
      action: action as EventRuleAction
    }
  };
}

/**
 * Movexums standardrutin för ett event (planen § 3 C, SISP 2026-12). Alla
 * tenant-breda; materialiseras lazy och redigeras under Events → Rutiner.
 */
export const DEFAULT_EVENT_RULES: readonly EventRuleInput[] = [
  {
    name: 'Save the date',
    anchor: 'event_start',
    offset_days: -28,
    repeat: 'once',
    condition: 'save_the_date_not_sent',
    action: 'save_the_date',
    task_title: 'Skicka save the date för {{event}}',
    task_kind: 'email',
    active: true
  },
  {
    name: 'Inbjudan',
    anchor: 'event_start',
    offset_days: -21,
    repeat: 'once',
    condition: 'invite_not_sent',
    action: 'invite',
    task_title: 'Skicka inbjudan till {{event}}',
    task_kind: 'email',
    active: true
  },
  {
    name: 'Påminnelse',
    anchor: 'event_start',
    offset_days: -7,
    repeat: 'once',
    condition: 'reminder_not_sent',
    action: 'reminder',
    task_title: 'Påminn dem som inte svarat: {{event}}',
    task_kind: 'email',
    active: true
  },
  {
    name: 'Utvärdering kopplad',
    anchor: 'event_start',
    offset_days: -7,
    repeat: 'once',
    condition: 'no_evaluation',
    action: 'evaluation',
    task_title: 'Koppla en utvärdering till {{event}}',
    task_kind: 'prep',
    active: true
  },
  {
    name: 'Körschema & praktisk info',
    anchor: 'event_start',
    offset_days: -3,
    repeat: 'once',
    condition: 'always',
    action: 'program',
    task_title: 'Skriv körschema och praktisk information för {{event}}',
    task_kind: 'prep',
    active: true
  },
  {
    name: 'Incheckning förberedd',
    anchor: 'event_start',
    offset_days: -1,
    repeat: 'once',
    condition: 'always',
    action: 'checkin',
    task_title: 'Förbered incheckningen för {{event}} (svaren inne, QR-koderna fungerar)',
    task_kind: 'prep',
    active: true
  },
  {
    name: 'Tack & utvärdering',
    anchor: 'event_end',
    offset_days: 1,
    repeat: 'once',
    condition: 'thank_you_not_sent',
    action: 'thank_you',
    task_title: 'Skicka tack och utvärdering till deltagarna på {{event}}',
    task_kind: 'email',
    active: true
  },
  {
    name: 'Inlägg & nyhet',
    anchor: 'event_end',
    offset_days: 3,
    repeat: 'once',
    condition: 'always',
    action: 'post',
    task_title: 'Skriv inlägg och nyhet om {{event}}',
    task_kind: 'other',
    active: true
  },
  {
    name: 'Utfall till målen',
    anchor: 'event_end',
    offset_days: 7,
    repeat: 'once',
    condition: 'not_completed',
    action: 'outcome',
    task_title: 'Markera {{event}} som genomfört och för in utfallet mot målen',
    task_kind: 'admin',
    active: true
  }
];

// ─── Målet: ett event med det plattformen vet om det ───────────────────────

export interface EventChecklistEventLike {
  id: string;
  name: string;
  type?: string | null;
  status?: string | null;
  starts_at: string;
  ends_at?: string | null;
  /** Utfallet markerat (§ 53.4). */
  completed_at?: string | null;
  /** Automatiska påminnelser som gått (§ 55.11). */
  reminder_unanswered_sent_at?: string | null;
  reminder_confirmed_sent_at?: string | null;
  /** Automatiska påminnelser konfigurerade (dagar före; 0 = av). */
  remind_unanswered_days?: number;
  remind_confirmed_days?: number;
}

/** Ett utskick kopplat till eventet (`email_campaigns.event`, § 55). */
export interface EventChecklistCampaignLike {
  template_key?: string | null;
  status?: string | null;
  sent_at?: string | null;
  send_at?: string | null;
}

/** En utvärdering kopplad till eventet (`surveys.link_kind = event`, § 47.4). */
export interface EventChecklistSurveyLike {
  is_template?: boolean;
  sent_at?: string | null;
  send_at?: string | null;
}

export interface EventChecklistTarget {
  event: EventChecklistEventLike;
  campaigns: readonly EventChecklistCampaignLike[];
  surveys: readonly EventChecklistSurveyLike[];
  /** Inbjudna rader i deltagarlistan (för en inbjudan skickad utanför kampanjmotorn). */
  invitedCount?: number;
}

/** Ett utskick som en människa skickat eller schemalagt räknas som hanterat. */
const HANDLED_CAMPAIGN_STATUSES: ReadonlySet<string> = new Set(['scheduled', 'sending', 'sent']);

function campaignHandled(c: EventChecklistCampaignLike): boolean {
  return HANDLED_CAMPAIGN_STATUSES.has(String(c.status ?? ''));
}

function handledCampaigns(target: EventChecklistTarget, keys: readonly string[]): EventChecklistCampaignLike[] {
  return target.campaigns.filter((c) => keys.includes(String(c.template_key ?? '')) && campaignHandled(c));
}

/** ÅÅÅÅ-MM-DD i svensk tid ur en PB-/ISO-tidsstämpel; tomt när den inte går att tolka. */
export function eventDateKey(iso: string | null | undefined): string | null {
  if (!iso) return null;
  const d = new Date(String(iso).replace(' ', 'T'));
  if (Number.isNaN(d.getTime())) return null;
  return stockholmDateKey(d);
}

function firstDateKey(values: Array<string | null | undefined>): string | null {
  const keys = values.map((v) => eventDateKey(v)).filter((k): k is string => Boolean(k));
  if (keys.length === 0) return null;
  return keys.sort(compareDateOnly)[0];
}

function anchorDateOf(anchor: EventRuleAnchor, t: EventChecklistTarget): string | null {
  switch (anchor) {
    case 'event_start':
      return eventDateKey(t.event.starts_at);
    case 'event_end':
      return eventDateKey(t.event.ends_at || t.event.starts_at);
    case 'invite_sent':
      return firstDateKey(handledCampaigns(t, ['event_invite']).map((c) => c.sent_at || c.send_at));
    default:
      return null;
  }
}

const evaluations = (t: EventChecklistTarget) => t.surveys.filter((s) => !s.is_template);

function conditionHoldsFor(condition: EventRuleCondition, t: EventChecklistTarget): boolean {
  const e = t.event;
  switch (condition) {
    case 'always':
      return true;
    case 'save_the_date_not_sent':
      return handledCampaigns(t, ['save_the_date']).length === 0;
    case 'invite_not_sent':
      return handledCampaigns(t, ['event_invite']).length === 0 && !(t.invitedCount && t.invitedCount > 0);
    case 'reminder_not_sent':
      return (
        handledCampaigns(t, ['reminder', 'confirmed_reminder']).length === 0 &&
        !e.reminder_unanswered_sent_at &&
        !e.reminder_confirmed_sent_at
      );
    case 'no_evaluation':
      return evaluations(t).length === 0;
    case 'thank_you_not_sent':
      return handledCampaigns(t, ['thank_you']).length === 0 && !evaluations(t).some((s) => s.sent_at || s.send_at);
    case 'not_completed':
      return !e.completed_at;
    default:
      return false;
  }
}

export interface EventFollowupExtra {
  eventId: string;
}

export type PlannedEventFollowup = PlannedFollowupItem<EventFollowupExtra>;

export const EVENT_RULE_KEY_PREFIX = 'ev:';
export const EVENT_RULE_MAX_OCCURRENCES = 12;

const SV_MONTHS = ['januari', 'februari', 'mars', 'april', 'maj', 'juni', 'juli', 'augusti', 'september', 'oktober', 'november', 'december'];

/** "15 januari" ur en datumnyckel — för {{date}} i titlar. */
export function eventDateLabel(dateKey: string | null): string {
  if (!dateKey) return '';
  const [y, m, d] = dateKey.split('-').map((v) => Number(v));
  if (!y || !m || !d) return '';
  return `${d} ${SV_MONTHS[m - 1] ?? ''}`.trim();
}

export function createEventFollowupAdapter(
  targets: readonly EventChecklistTarget[]
): FollowupAdapter<EventRule, EventChecklistTarget, EventFollowupExtra> {
  return {
    keyPrefix: EVENT_RULE_KEY_PREFIX,
    targets: (rule) => (rule.event_type ? targets.filter((t) => t.event.type === rule.event_type) : targets.slice()),
    targetId: (_rule, t) => t.event.id,
    ruleApplies: () => true,
    anchorDate: (rule, t) => anchorDateOf(rule.anchor, t),
    untilDate: (_rule, t) => eventDateKey(t.event.ends_at || t.event.starts_at),
    cancelled: (_rule, t) => t.event.status === 'cancelled',
    conditionHolds: (rule, t) => conditionHoldsFor(rule.condition, t),
    titleVars: (_rule, t) => ({
      event: (t.event.name ?? '').trim() || 'eventet',
      date: eventDateLabel(eventDateKey(t.event.starts_at)),
      type: isEventType(t.event.type) ? EVENT_TYPE_LABEL[t.event.type] : 'event'
    }),
    extra: (_rule, t) => ({ eventId: t.event.id })
  };
}

export function planEventFollowups(input: {
  targets: readonly EventChecklistTarget[];
  rules: readonly EventRule[];
}): FollowupPlan<EventFollowupExtra> {
  return planFollowups(createEventFollowupAdapter(input.targets), input.rules, {
    maxOccurrences: EVENT_RULE_MAX_OCCURRENCES
  });
}

// ─── Checklistan som den visas ──────────────────────────────────────────────

export type EventStepState = 'done' | 'late' | 'today' | 'upcoming';

export interface EventChecklistStep {
  /** `tasks.rule_key` — samma nyckel som kortet i Mina uppgifter. */
  key: string;
  ruleId: string;
  ruleName: string;
  title: string;
  /** ÅÅÅÅ-MM-DD. */
  dueDate: string;
  action: EventRuleAction;
  condition: EventRuleCondition;
  state: EventStepState;
  /** Dagar kvar till förfallodagen (negativt = försenat). */
  daysLeft: number;
  /** Kortet i `tasks`, när synken hunnit skapa det. */
  taskId?: string;
  /** Sant när steget stängdes av att villkoret upphörde (inte av en människa). */
  autoClosed: boolean;
  /** Steget sköts (eller kommer skötas) av plattformen själv — visas som not. */
  autoNote?: string;
}

function autoNoteFor(action: EventRuleAction, t: EventChecklistTarget): string | undefined {
  const e = t.event;
  if (action === 'reminder' || action === 'confirmed_reminder') {
    const days = action === 'reminder' ? e.remind_unanswered_days ?? 0 : e.remind_confirmed_days ?? 0;
    const sent = action === 'reminder' ? e.reminder_unanswered_sent_at : e.reminder_confirmed_sent_at;
    if (sent) return 'Skickad automatiskt';
    if (days > 0) return `Skickas automatiskt ${days} ${days === 1 ? 'dag' : 'dagar'} före`;
    return undefined;
  }
  if (action === 'thank_you') {
    const scheduled = evaluations(t).find((s) => s.send_at && !s.sent_at);
    if (scheduled) return 'Utvärderingens utskick är schemalagt';
    if (evaluations(t).some((s) => s.sent_at)) return 'Utvärderingen är utskickad';
  }
  return undefined;
}

/**
 * Checklistan för ETT event: planens steg (öppna OCH upphörda) parade med
 * befintliga kort. Ett steg är klart när villkoret upphört ELLER när kortet
 * stängts av en människa; annars försenat, i dag eller kommande efter
 * förfallodagen. `today` är dagens datumnyckel i svensk tid.
 */
export function buildEventChecklist(input: {
  target: EventChecklistTarget;
  rules: readonly EventRule[];
  tasks: readonly ExistingFollowupTask[];
  today: string;
}): EventChecklistStep[] {
  const plan = planEventFollowups({ targets: [input.target], rules: input.rules });
  const byKey = new Map(input.tasks.map((t) => [t.rule_key, t]));
  const ruleName = new Map(input.rules.map((r) => [r.id, r]));
  const steps: EventChecklistStep[] = [];
  const push = (item: PlannedEventFollowup, holds: boolean) => {
    const rule = ruleName.get(item.ruleId);
    const task = byKey.get(item.key);
    const humanClosed = Boolean(task && !FOLLOWUP_OPEN_STATUSES.has(task.status));
    const daysLeft = daysBetween(input.today, item.dueDate);
    let state: EventStepState;
    if (!holds || humanClosed) state = 'done';
    else if (daysLeft < 0) state = 'late';
    else if (daysLeft === 0) state = 'today';
    else state = 'upcoming';
    steps.push({
      key: item.key,
      ruleId: item.ruleId,
      ruleName: rule?.name ?? item.title,
      title: item.title,
      dueDate: item.dueDate,
      action: rule?.action ?? 'none',
      condition: rule?.condition ?? 'always',
      state,
      daysLeft,
      taskId: task?.id,
      autoClosed: !holds && !humanClosed,
      autoNote: rule ? autoNoteFor(rule.action, input.target) : undefined
    });
  };
  plan.wanted.forEach((w) => push(w, true));
  plan.resolved.forEach((r) => push(r, false));
  steps.sort((a, b) => compareDateOnly(a.dueDate, b.dueDate) || a.ruleName.localeCompare(b.ruleName, 'sv'));
  return steps;
}

export interface EventChecklistSummary {
  total: number;
  done: number;
  late: number;
  today: number;
  /** Nästa öppna steg (försenat först, sedan närmast i tid). */
  next: EventChecklistStep | null;
}

export function summarizeEventChecklist(steps: readonly EventChecklistStep[]): EventChecklistSummary {
  const open = steps.filter((s) => s.state !== 'done');
  const next = open.find((s) => s.state === 'late') ?? open.find((s) => s.state === 'today') ?? open[0] ?? null;
  return {
    total: steps.length,
    done: steps.filter((s) => s.state === 'done').length,
    late: steps.filter((s) => s.state === 'late').length,
    today: steps.filter((s) => s.state === 'today').length,
    next
  };
}

/** Etikett för förfallodagen relativt eventet: "3 dagar kvar", "i dag", "2 dagar sen". */
export function eventStepDueLabel(step: Pick<EventChecklistStep, 'daysLeft' | 'state'>): string {
  if (step.state === 'done') return 'Klart';
  if (step.daysLeft === 0) return 'I dag';
  if (step.daysLeft < 0) {
    const n = -step.daysLeft;
    return `${n} ${n === 1 ? 'dag' : 'dagar'} sen`;
  }
  return `om ${step.daysLeft} ${step.daysLeft === 1 ? 'dag' : 'dagar'}`;
}
