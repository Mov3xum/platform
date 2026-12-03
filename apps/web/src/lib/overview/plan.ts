// "Hjälp mig prioritera" i Mina uppgifter (/inkorg, CLAUDE.md § 44.4): lägger
// de öppna korten på ett schema över de kommande arbetsdagarna.
//
// Ren, enhetstestad logik — ingen IO, ingen AI. Schemat RÄKNAS varje gång ur
// korten + agendan och sparas aldrig: inga förfallodatum ändras, inget skrivs.
// Samma indata ger samma schema, så det går att förklara varför ett kort
// hamnade där det hamnade (varje block bär sitt skäl).
//
// All tid räknas i SVENSK väggklocka (§ 38): en dag är en "YYYY-MM-DD"-nyckel
// och ett klockslag är minuter efter midnatt.

import { stockholmDateKey, stockholmWallClock } from '@platform/shared';
import { dueDayDiff } from './group';
import type { AgendaItem, WorkItem } from './status';

/** Valbar tid per uppgift (korten saknar egen tidsuppskattning). */
export const PLAN_SLOT_OPTIONS = [30, 45, 60, 90] as const;
export const DEFAULT_PLAN_SLOT_MINUTES = 60;
/** Schemat täcker så här många arbetsdagar (mån–fre) framåt. */
export const PLAN_WORKDAYS = 5;

/** Arbetsdagen schemat lägger uppgifter i: 08–17 med lunch 12–13. */
export const PLAN_DAY_START = 8 * 60;
export const PLAN_DAY_END = 17 * 60;
export const PLAN_LUNCH: readonly [number, number] = [12 * 60, 13 * 60];
const GRID = 15;
const DAY_MINUTES = 24 * 60;

export type PlanTone = 'overdue' | 'today' | 'started' | 'soon' | 'normal';

export interface PlanRank {
  /** Lägre = tidigare i schemat. */
  target: number;
  /** Skälet i klartext — visas på blocket. */
  reason: string;
  tone: PlanTone;
}

export interface PlanBlock {
  type: 'task';
  item: WorkItem;
  dayKey: string;
  /** Minuter efter midnatt, svensk tid. */
  start: number;
  end: number;
  reason: string;
  tone: PlanTone;
  /** Hamnade efter sitt förfallodatum (som ännu inte passerat). */
  late: boolean;
}

export interface PlanMeeting {
  type: 'meeting';
  id: string;
  title: string;
  source: AgendaItem['source'];
  url?: string;
  start: number;
  end: number;
  /** Outlook-möten tar tid i schemat; Movexums event visas bara. */
  blocking: boolean;
}

export type PlanEntry = PlanBlock | PlanMeeting;

export interface PlanDay {
  key: string;
  isToday: boolean;
  entries: PlanEntry[];
  /** Heldagsposter ur agendan (visas, tar ingen tid). */
  allDay: { id: string; title: string; source: AgendaItem['source'] }[];
  /** Ledig arbetstid före utplacering (minuter). */
  freeMinutes: number;
  taskCount: number;
  meetingCount: number;
}

export interface PlanListed {
  item: WorkItem;
  reason: string;
  tone: PlanTone;
}

export interface WorkPlan {
  days: PlanDay[];
  /** Första blocket — "börja här". */
  first: PlanBlock | null;
  /** Kort i "Väntar": de ligger hos någon annan och får ingen tid. */
  waiting: PlanListed[];
  /** Kort som inte ryms inom schemats dagar. */
  later: PlanListed[];
  totals: {
    planned: number;
    neededMinutes: number;
    freeMinutes: number;
    late: number;
    overdue: number;
  };
}

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

/** "09:15" för minuter efter midnatt. */
export function planTimeLabel(minutes: number): string {
  const m = Math.max(0, Math.min(DAY_MINUTES, Math.round(minutes)));
  return `${pad2(Math.floor(m / 60))}:${pad2(m % 60)}`;
}

function keyParts(key: string): [number, number, number] {
  const [y, m, d] = key.split('-').map((n) => Number.parseInt(n, 10));
  return [y || 1970, m || 1, d || 1];
}

export function addDaysToKey(key: string, days: number): string {
  const [y, m, d] = keyParts(key);
  const t = new Date(Date.UTC(y, m - 1, d + days));
  return `${t.getUTCFullYear()}-${pad2(t.getUTCMonth() + 1)}-${pad2(t.getUTCDate())}`;
}

/** 0 = söndag … 6 = lördag. */
export function weekdayOfKey(key: string): number {
  const [y, m, d] = keyParts(key);
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay();
}

function isWorkday(key: string): boolean {
  const wd = weekdayOfKey(key);
  return wd !== 0 && wd !== 6;
}

/** "Idag", "Imorgon" eller "måndag 7 dec." */
export function planDayLabel(key: string, todayKey: string): string {
  if (key === todayKey) return 'Idag';
  if (key === addDaysToKey(todayKey, 1)) return 'Imorgon';
  const [y, m, d] = keyParts(key);
  const label = new Date(Date.UTC(y, m - 1, d))
    .toLocaleDateString('sv-SE', { weekday: 'long', day: 'numeric', month: 'short', timeZone: 'UTC' })
    .replace(/\.$/, '');
  return label.charAt(0).toUpperCase() + label.slice(1);
}

function shortDate(iso: string): string {
  // sv-SE skriver "8 dec." — punkten tas bort så etiketten kan stå i en mening.
  return new Date(iso)
    .toLocaleDateString('sv-SE', { day: 'numeric', month: 'short', timeZone: 'Europe/Stockholm' })
    .replace(/\.$/, '');
}

/**
 * Hur bråttom ett kort är. Ordningen: försenat (mest försenat först) →
 * förfaller idag → påbörjat → förfaller inom en vecka (i datumordning) →
 * tilldelat av en kollega → utan datum → förfaller längre fram.
 */
export function rankWorkItem(item: WorkItem, now: Date): PlanRank {
  const diff = dueDayDiff(item.dueAt, now);
  const started = item.status === 'in_progress';
  if (diff !== null && diff < 0) {
    const n = -diff;
    return { target: diff, reason: `Försenad ${n} ${n === 1 ? 'dag' : 'dagar'}`, tone: 'overdue' };
  }
  if (diff === 0) return { target: 0, reason: 'Förfaller idag', tone: 'today' };
  if (started) {
    const due =
      diff === null ? '' : diff === 1 ? ' · förfaller imorgon' : ` · förfaller ${shortDate(item.dueAt!)}`;
    return { target: 0.5, reason: `Påbörjad${due}`, tone: 'started' };
  }
  if (diff !== null && diff <= 7) {
    return {
      target: diff,
      reason: diff === 1 ? 'Förfaller imorgon' : `Förfaller om ${diff} dagar`,
      tone: 'soon'
    };
  }
  if (item.assignedToMe) {
    const due = diff === null ? '' : ` · förfaller ${shortDate(item.dueAt!)}`;
    return { target: 3.5, reason: `Tilldelad dig${due}`, tone: 'normal' };
  }
  if (diff !== null) {
    return { target: diff, reason: `Förfaller ${shortDate(item.dueAt!)}`, tone: 'normal' };
  }
  return { target: 7.5, reason: 'Saknar datum', tone: 'normal' };
}

function dueTime(item: WorkItem): number {
  const t = item.dueAt ? new Date(item.dueAt).getTime() : Number.NaN;
  return Number.isNaN(t) ? Number.POSITIVE_INFINITY : t;
}

/** Korten i den ordning de bör göras (stabil och deterministisk). */
export function rankWorkItems(items: WorkItem[], now: Date): (PlanListed & { target: number })[] {
  return items
    .map((item) => ({ item, ...rankWorkItem(item, now) }))
    .sort((a, b) => {
      if (a.target !== b.target) return a.target - b.target;
      const sa = a.item.status === 'in_progress' ? 0 : 1;
      const sb = b.item.status === 'in_progress' ? 0 : 1;
      if (sa !== sb) return sa - sb;
      const da = dueTime(a.item);
      const db = dueTime(b.item);
      if (da !== db) return da - db;
      const byTitle = a.item.title.localeCompare(b.item.title, 'sv');
      return byTitle !== 0 ? byTitle : a.item.id.localeCompare(b.item.id);
    });
}

interface AgendaSpan {
  item: AgendaItem;
  startKey: string;
  startMin: number;
  endKey: string;
  endMin: number;
  allDay: boolean;
}

function agendaSpan(item: AgendaItem): AgendaSpan | null {
  const start = new Date(item.startsAt);
  if (Number.isNaN(start.getTime())) return null;
  const sw = stockholmWallClock(start);
  const rawEnd = item.endsAt ? new Date(item.endsAt) : null;
  const hasEnd = rawEnd !== null && !Number.isNaN(rawEnd.getTime()) && rawEnd.getTime() > start.getTime();
  // Rent datumfält (midnatt, inget slut) eller ≥ 23 h = heldag.
  const dateOnly = !hasEnd && sw.hour === 0 && sw.minute === 0;
  const end = hasEnd ? rawEnd! : new Date(start.getTime() + 60 * 60_000);
  const allDay = dateOnly || end.getTime() - start.getTime() >= 23 * 60 * 60_000;
  const ew = stockholmWallClock(end);
  let endKey = stockholmDateKey(end);
  let endMin = ew.hour * 60 + ew.minute;
  // Slutar exakt vid midnatt → hör till dagen före.
  if (endMin === 0 && endKey > stockholmDateKey(start)) {
    endKey = addDaysToKey(endKey, -1);
    endMin = DAY_MINUTES;
  }
  return {
    item,
    startKey: stockholmDateKey(start),
    startMin: sw.hour * 60 + sw.minute,
    endKey,
    endMin,
    allDay
  };
}

function ceilToGrid(n: number): number {
  return Math.ceil(n / GRID) * GRID;
}

/** Drar bort `busy` ur `free`; båda är [start, slut)-intervall i minuter. */
function subtract(free: [number, number][], busy: [number, number][]): [number, number][] {
  let out = free;
  for (const [bs, be] of busy) {
    const next: [number, number][] = [];
    for (const [fs, fe] of out) {
      if (be <= fs || bs >= fe) {
        next.push([fs, fe]);
        continue;
      }
      if (bs > fs) next.push([fs, bs]);
      if (be < fe) next.push([ceilToGrid(be), fe]);
    }
    out = next.filter(([s, e]) => e > s);
  }
  return out;
}

export interface BuildPlanOptions {
  slotMinutes?: number;
  workdays?: number;
}

/**
 * Bygger schemat: rangordnar de öppna korten och lägger dem i tur och ordning
 * i den lediga arbetstiden (08–17, lunch 12–13, minus Outlook-möten) över de
 * kommande arbetsdagarna. Idag börjar vid nästa kvart.
 */
export function buildWorkPlan(
  items: WorkItem[],
  agenda: AgendaItem[],
  now: Date,
  options: BuildPlanOptions = {}
): WorkPlan {
  const slot = (PLAN_SLOT_OPTIONS as readonly number[]).includes(options.slotMinutes ?? -1)
    ? options.slotMinutes!
    : DEFAULT_PLAN_SLOT_MINUTES;
  const workdays = Math.max(1, Math.min(10, options.workdays ?? PLAN_WORKDAYS));

  const todayKey = stockholmDateKey(now);
  const nowWc = stockholmWallClock(now);
  const nowMin = nowWc.hour * 60 + nowWc.minute;

  // Dagarna: idag om det är en arbetsdag med tid kvar, sedan mån–fre framåt.
  const dayKeys: string[] = [];
  let cursor = todayKey;
  if (!isWorkday(cursor) || nowMin >= PLAN_DAY_END) cursor = addDaysToKey(cursor, 1);
  for (let guard = 0; dayKeys.length < workdays && guard < 60; guard++) {
    if (isWorkday(cursor)) dayKeys.push(cursor);
    cursor = addDaysToKey(cursor, 1);
  }

  const spans = agenda.map(agendaSpan).filter((s): s is AgendaSpan => s !== null);

  const days: PlanDay[] = [];
  const free: { day: number; start: number; end: number }[] = [];

  dayKeys.forEach((key, dayIdx) => {
    const meetings: PlanMeeting[] = [];
    const allDay: PlanDay['allDay'] = [];
    for (const s of spans) {
      if (key < s.startKey || key > s.endKey) continue;
      if (s.allDay) {
        allDay.push({ id: s.item.id, title: s.item.title, source: s.item.source });
        continue;
      }
      const start = key === s.startKey ? s.startMin : 0;
      const end = key === s.endKey ? s.endMin : DAY_MINUTES;
      if (end <= start) continue;
      meetings.push({
        type: 'meeting',
        id: s.item.id,
        title: s.item.title,
        source: s.item.source,
        url: s.item.url,
        start,
        end,
        blocking: s.item.source === 'outlook'
      });
    }

    const isToday = key === todayKey;
    const dayStart = isToday ? Math.max(PLAN_DAY_START, ceilToGrid(nowMin)) : PLAN_DAY_START;
    let intervals: [number, number][] = [
      [dayStart, PLAN_LUNCH[0]],
      [Math.max(dayStart, PLAN_LUNCH[1]), PLAN_DAY_END]
    ];
    intervals = intervals.filter(([s, e]) => e > s);
    intervals = subtract(
      intervals,
      meetings.filter((m) => m.blocking).map((m) => [m.start, m.end] as [number, number])
    );

    let freeMinutes = 0;
    for (const [s, e] of intervals) {
      freeMinutes += e - s;
      free.push({ day: dayIdx, start: s, end: e });
    }
    days.push({
      key,
      isToday,
      entries: [...meetings],
      allDay,
      freeMinutes,
      taskCount: 0,
      meetingCount: meetings.length
    });
  });

  const open = items.filter((it) => it.status === 'todo' || it.status === 'in_progress');
  const ranked = rankWorkItems(open, now);
  const waiting: PlanListed[] = rankWorkItems(
    items.filter((it) => it.status === 'waiting'),
    now
  ).map(({ item, reason, tone }) => ({ item, reason, tone }));

  const later: PlanListed[] = [];
  let first: PlanBlock | null = null;
  let late = 0;
  let planned = 0;

  for (const r of ranked) {
    const spot = free.find((f) => f.end - f.start >= slot);
    if (!spot) {
      later.push({ item: r.item, reason: r.reason, tone: r.tone });
      continue;
    }
    const day = days[spot.day];
    const dueKey = r.item.dueAt ? stockholmDateKey(new Date(r.item.dueAt)) : null;
    const isLate = dueKey !== null && r.tone !== 'overdue' && day.key > dueKey;
    const block: PlanBlock = {
      type: 'task',
      item: r.item,
      dayKey: day.key,
      start: spot.start,
      end: spot.start + slot,
      reason: r.reason,
      tone: r.tone,
      late: isLate
    };
    spot.start += slot;
    day.entries.push(block);
    day.taskCount++;
    planned++;
    if (isLate) late++;
    if (!first) first = block;
  }

  for (const day of days) {
    day.entries.sort((a, b) => a.start - b.start || (a.type === 'meeting' ? -1 : 1));
  }

  return {
    days,
    first,
    waiting,
    later,
    totals: {
      planned,
      neededMinutes: ranked.length * slot,
      freeMinutes: days.reduce((sum, d) => sum + d.freeMinutes, 0),
      late,
      overdue: ranked.filter((r) => r.tone === 'overdue').length
    }
  };
}

/** "ca 3 h", "45 min", "ca 2,5 h". */
export function planDurationLabel(minutes: number): string {
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.round((minutes / 60) * 2) / 2;
  return `ca ${String(hours).replace('.', ',')} h`;
}
