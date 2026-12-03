import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  addDaysToKey,
  buildWorkPlan,
  planDayLabel,
  planDurationLabel,
  planTimeLabel,
  rankWorkItems,
  weekdayOfKey,
  type PlanBlock
} from './plan';
import type { AgendaItem, WorkItem } from './status';

// Torsdag 3 december 2026, 09:07 svensk tid (UTC+1).
const NOW = new Date('2026-12-03T08:07:00Z');

function item(id: string, over: Partial<WorkItem> = {}): WorkItem {
  return {
    id,
    source: 'task',
    status: 'todo',
    title: `Uppgift ${id}`,
    kind: 'other',
    canEdit: true,
    ...over
  };
}

function due(key: string): string {
  return `${key} 00:00:00.000Z`;
}

function blocks(plan: ReturnType<typeof buildWorkPlan>): PlanBlock[] {
  return plan.days.flatMap((d) => d.entries.filter((e): e is PlanBlock => e.type === 'task'));
}

test('dagnycklar: addera dagar och veckodag', () => {
  assert.equal(addDaysToKey('2026-12-31', 1), '2027-01-01');
  assert.equal(addDaysToKey('2026-03-01', -1), '2026-02-28');
  assert.equal(weekdayOfKey('2026-12-03'), 4);
  assert.equal(planDayLabel('2026-12-03', '2026-12-03'), 'Idag');
  assert.equal(planDayLabel('2026-12-04', '2026-12-03'), 'Imorgon');
  assert.equal(planDayLabel('2026-12-07', '2026-12-03'), 'Måndag 7 dec');
  assert.equal(planTimeLabel(555), '09:15');
  assert.equal(planDurationLabel(45), '45 min');
  assert.equal(planDurationLabel(150), 'ca 2,5 h');
});

test('rangordning: försenat → idag → påbörjat → deadline → tilldelat → utan datum → längre fram', () => {
  const ranked = rankWorkItems(
    [
      item('langre', { dueAt: due('2026-12-20') }),
      item('utan'),
      item('tilldelad', { assignedToMe: true }),
      item('vecka', { dueAt: due('2026-12-08') }),
      item('imorgon', { dueAt: due('2026-12-04') }),
      item('paborjad', { status: 'in_progress' }),
      item('idag', { dueAt: due('2026-12-03') }),
      item('sen1', { dueAt: due('2026-12-02') }),
      item('sen5', { dueAt: due('2026-11-28') })
    ],
    NOW
  );
  assert.deepEqual(
    ranked.map((r) => r.item.id),
    ['sen5', 'sen1', 'idag', 'paborjad', 'imorgon', 'tilldelad', 'vecka', 'utan', 'langre']
  );
  assert.equal(ranked[0].reason, 'Försenad 5 dagar');
  assert.equal(ranked[1].reason, 'Försenad 1 dag');
  assert.equal(ranked[2].reason, 'Förfaller idag');
  assert.equal(ranked[3].reason, 'Påbörjad');
  assert.equal(ranked[4].reason, 'Förfaller imorgon');
  assert.equal(ranked[6].reason, 'Förfaller om 5 dagar');
  assert.equal(ranked[7].reason, 'Saknar datum');
  assert.equal(ranked[8].reason, 'Förfaller 20 dec');
});

test('idag börjar vid nästa kvart, lunchen hålls fri och helgen hoppas över', () => {
  const plan = buildWorkPlan(
    Array.from({ length: 9 }, (_, i) => item(`t${i}`)),
    [],
    NOW,
    { slotMinutes: 60 }
  );
  assert.deepEqual(
    plan.days.map((d) => d.key),
    ['2026-12-03', '2026-12-04', '2026-12-07', '2026-12-08', '2026-12-09']
  );
  const b = blocks(plan);
  // 09:15–12:00 rymmer två hela timmar, 13–17 fyra → sex idag, resten fredag.
  assert.deepEqual(
    b.slice(0, 7).map((x) => `${x.dayKey} ${planTimeLabel(x.start)}`),
    [
      '2026-12-03 09:15',
      '2026-12-03 10:15',
      '2026-12-03 13:00',
      '2026-12-03 14:00',
      '2026-12-03 15:00',
      '2026-12-03 16:00',
      '2026-12-04 08:00'
    ]
  );
  assert.equal(plan.first?.item.id, 't0');
  assert.equal(plan.totals.planned, 9);
  assert.equal(plan.totals.neededMinutes, 9 * 60);
});

test('Outlook-möten blockerar tid, Movexums event och heldagar gör det inte', () => {
  const agenda: AgendaItem[] = [
    // Fredag 09:00–10:30 svensk tid.
    { id: 'm1', source: 'outlook', title: 'Styrgrupp', startsAt: '2026-12-04T08:00:00Z', endsAt: '2026-12-04T09:30:00Z' },
    // Event fredag 13:00–15:00 — visas men blockerar inte.
    { id: 'e1', source: 'event', title: 'Frukostträff', startsAt: '2026-12-04T12:00:00Z', endsAt: '2026-12-04T14:00:00Z' },
    // Heldag (rent datum).
    { id: 'e2', source: 'event', title: 'Demodag', startsAt: '2026-12-04 23:00:00.000Z' }
  ];
  // Torsdag 17:30: arbetsdagen är slut, så schemat börjar på fredag.
  const evening = new Date('2026-12-03T16:30:00Z');
  const plan = buildWorkPlan([item('a'), item('b'), item('c')], agenda, evening, { slotMinutes: 60 });
  assert.equal(plan.days[0].key, '2026-12-04');
  assert.equal(plan.days[0].isToday, false);
  const b = blocks(plan);
  assert.deepEqual(
    b.map((x) => planTimeLabel(x.start)),
    ['08:00', '10:30', '13:00']
  );
  assert.equal(plan.days[0].meetingCount, 2);
  // 9 h − 1 h lunch − 1,5 h möte.
  assert.equal(plan.days[0].freeMinutes, 390);
  // Demodagen 5 dec (00:00 svensk tid) är en lördag → syns inte i schemat.
  assert.equal(plan.days[0].allDay.length, 0);
});

test('heldagspost visas som not och tar ingen tid', () => {
  const agenda: AgendaItem[] = [
    { id: 'h', source: 'outlook', title: 'Konferens', startsAt: '2026-12-03T23:00:00Z', endsAt: '2026-12-04T23:00:00Z' }
  ];
  const plan = buildWorkPlan([item('a')], agenda, new Date('2026-12-03T16:30:00Z'));
  assert.deepEqual(plan.days[0].allDay.map((x) => x.title), ['Konferens']);
  assert.equal(plan.days[0].freeMinutes, 8 * 60);
  assert.equal(plan.days[0].meetingCount, 0);
});

test('väntar-kort får ingen tid, klara tas inte med, överskott hamnar i senare', () => {
  const many = Array.from({ length: 50 }, (_, i) => item(`t${String(i).padStart(2, '0')}`));
  const plan = buildWorkPlan(
    [...many, item('w', { status: 'waiting' }), item('d', { status: 'done' })],
    [],
    new Date('2026-12-03T16:30:00Z'),
    { slotMinutes: 60 }
  );
  // 5 dagar × 8 h.
  assert.equal(plan.totals.planned, 40);
  assert.equal(plan.later.length, 10);
  assert.deepEqual(plan.waiting.map((w) => w.item.id), ['w']);
  assert.ok(!blocks(plan).some((b) => b.item.id === 'd' || b.item.id === 'w'));
});

test('kort som hamnar efter sin deadline flaggas, redan försenade gör det inte', () => {
  const filler = Array.from({ length: 7 }, (_, i) =>
    item(`f${i}`, { dueAt: due('2026-12-04') })
  );
  const plan = buildWorkPlan(
    [...filler, item('z', { dueAt: due('2026-12-04') }), item('sen', { dueAt: due('2026-12-01') })],
    [],
    new Date('2026-12-03T16:30:00Z'),
    { slotMinutes: 60 }
  );
  const b = blocks(plan);
  assert.equal(b[0].item.id, 'sen');
  assert.equal(b[0].late, false);
  const z = b.find((x) => x.item.id === 'z');
  assert.equal(z?.dayKey, '2026-12-07');
  assert.equal(z?.late, true);
  assert.equal(plan.totals.late, 1);
  assert.equal(plan.totals.overdue, 1);
});

test('ogiltig tid per uppgift faller tillbaka på standard, tomt underlag ger tomt schema', () => {
  const plan = buildWorkPlan([item('a')], [], NOW, { slotMinutes: 7 });
  assert.equal(blocks(plan)[0].end - blocks(plan)[0].start, 60);
  const empty = buildWorkPlan([], [], NOW);
  assert.equal(empty.first, null);
  assert.equal(empty.totals.planned, 0);
  assert.equal(empty.days.length, 5);
});
