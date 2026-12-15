import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  HOME_SERIES_DAYS,
  bucketSeries,
  buildDailySeries,
  buildPulseGrid,
  cumulative,
  niceScale,
  parseHomePeriod,
  seriesStart,
  sumSeriesRange,
  summarizeGoalsForHome,
  swedishCount,
  trendTotals
} from './home-insights.ts';
import { buildGoalTree, type Goal, type GoalIndicator, type GoalStatusEntry } from './goals.ts';
import { phaseAdvanceDays } from './metrics.ts';

const END = '2026-12-15'; // en tisdag

test('buildDailySeries: sista elementet är slutdagen, dagar utanför fönstret räknas inte', () => {
  const s = buildDailySeries(['2026-12-15', '2026-12-15', '2026-12-14', '2026-12-01', '2027-01-01', 'skräp', null], END, 10);
  assert.equal(s.counts.length, 10);
  assert.equal(s.counts[9], 2);
  assert.equal(s.counts[8], 1);
  assert.equal(s.counts.reduce((a, b) => a + b, 0), 3); // 1 dec ligger 14 dagar bak, 2027 i framtiden
  assert.equal(seriesStart(s), '2026-12-06');
  assert.equal(s.complete, true);
});

test('buildDailySeries: PB-datetime tolkas på datumdelen', () => {
  const s = buildDailySeries(['2026-12-15 08:00:00.000Z'], END, 3);
  assert.deepEqual(s.counts, [0, 0, 1]);
});

test('sumSeriesRange: från inklusive, till exklusive, tål intervall utanför serien', () => {
  const s = buildDailySeries(['2026-12-13', '2026-12-14', '2026-12-15'], END, 5);
  assert.equal(sumSeriesRange(s, '2026-12-14', '2026-12-16'), 2);
  assert.equal(sumSeriesRange(s, '2026-12-13', '2026-12-14'), 1);
  assert.equal(sumSeriesRange(s, '2020-01-01', '2030-01-01'), 3);
  assert.equal(sumSeriesRange(s, '2026-12-16', '2026-12-20'), 0);
});

test('bucketSeries 30d: 30 dagshinkar, jämförda med dagarna före', () => {
  const s = buildDailySeries(['2026-12-15', '2026-11-15', '2026-11-16', '2026-11-16'], END, HOME_SERIES_DAYS);
  const b = bucketSeries(s, '30d');
  assert.equal(b.length, 30);
  assert.equal(b[29].from, '2026-12-15');
  assert.equal(b[29].value, 1);
  assert.equal(b[29].previous, 1); // 15 nov
  assert.equal(b[0].from, '2026-11-16');
  assert.equal(b[0].value, 2);
  assert.deepEqual(trendTotals(b), { current: 3, previous: 1, delta: 2, deltaPct: 200 });
});

test('bucketSeries 90d: 13 sjudagarsfönster som slutar idag', () => {
  const s = buildDailySeries(['2026-12-15', '2026-12-09', '2026-12-08', '2026-09-15'], END, HOME_SERIES_DAYS);
  const b = bucketSeries(s, '90d');
  assert.equal(b.length, 13);
  assert.equal(b[12].from, '2026-12-09');
  assert.equal(b[12].to, '2026-12-16');
  assert.equal(b[12].value, 2);
  assert.equal(b[11].value, 1);
  assert.equal(b[12].longLabel, '9–15 december');
  // 15 sep = den första dagen i fönstret (91 dagar), räknas i första hinken.
  assert.equal(b[0].from, '2026-09-16');
  assert.equal(b[0].previous, 0);
  assert.equal(trendTotals(b).current, 3);
  assert.equal(trendTotals(b).previous, 1);
});

test('bucketSeries 12m: kalendermånader, innevarande månad är påbörjad och jämförs med lika många dagar', () => {
  const s = buildDailySeries(
    ['2026-12-01', '2026-12-15', '2026-11-30', '2025-12-10', '2025-12-20', '2026-01-31'],
    END,
    HOME_SERIES_DAYS
  );
  const b = bucketSeries(s, '12m');
  assert.equal(b.length, 12);
  assert.equal(b[0].from, '2026-01-01');
  assert.equal(b[0].value, 1);
  assert.equal(b[0].partial, false);
  const last = b[11];
  assert.equal(last.label, 'dec');
  assert.equal(last.longLabel, 'december 2026');
  assert.equal(last.partial, true);
  assert.equal(last.value, 2);
  assert.equal(last.previous, 1); // bara 10 dec 2025 ligger inom de första 15 dagarna
  assert.equal(b[10].value, 1);
});

test('bucketSeries 12m: sista dagen i månaden är inte en påbörjad månad', () => {
  const b = bucketSeries(buildDailySeries([], '2026-11-30', HOME_SERIES_DAYS), '12m');
  assert.equal(b[11].partial, false);
});

test('serien räcker för 12 månader plus jämförelseåret', () => {
  const s = buildDailySeries([], END, HOME_SERIES_DAYS);
  // Första jämförelsemånaden är januari 2025.
  assert.ok(seriesStart(s) <= '2025-01-01');
});

test('trendTotals: procent är null när perioden före var tom', () => {
  const s = buildDailySeries(['2026-12-15'], END, 100);
  assert.equal(trendTotals(bucketSeries(s, '30d')).deltaPct, null);
});

test('cumulative och niceScale', () => {
  assert.deepEqual(cumulative([1, 0, 2]), [1, 1, 3]);
  assert.deepEqual(niceScale(9).ticks, [0, 5, 10]);
  assert.equal(niceScale(0).top, 1);
  assert.equal(niceScale(37).top, 40);
});

test('parseHomePeriod: okänt värde ger standard', () => {
  assert.equal(parseHomePeriod('12m'), '12m');
  assert.equal(parseHomePeriod('år'), '90d');
});

test('buildPulseGrid: veckor måndag först, framtida dagar är tomma, nivåer relativt toppdagen', () => {
  const s = buildDailySeries(
    ['2026-12-15', '2026-12-14', '2026-12-14', '2026-12-14', '2026-12-14', '2026-12-08'],
    END,
    60
  );
  const g = buildPulseGrid(s, 4);
  assert.equal(g.weeks.length, 4);
  const lastWeek = g.weeks[3];
  assert.equal(lastWeek.start, '2026-12-14');
  assert.equal(lastWeek.days[0]?.count, 4);
  assert.equal(lastWeek.days[0]?.level, 4);
  assert.equal(lastWeek.days[1]?.level, 1);
  assert.equal(lastWeek.days[2], null); // onsdag ligger i framtiden
  assert.equal(g.total, 6);
  assert.equal(g.activeDays, 3);
  assert.equal(g.max, 4);
  assert.equal(g.best?.date, '2026-12-14');
  assert.equal(g.streak, 2);
  assert.equal(g.days, 23); // tre hela veckor + måndag och tisdag
  assert.equal(g.weeks[0].monthLabel, 'nov');
});

test('buildPulseGrid: en tom dag idag bryter inte sviten', () => {
  const g = buildPulseGrid(buildDailySeries(['2026-12-14', '2026-12-13'], END, 30), 2);
  assert.equal(g.streak, 2);
});

test('summarizeGoalsForHome: bara övergripande mål, risk före försenad', () => {
  const goal = (id: string, kind: 'overall' | 'personal', area = 'inflode_varumarke'): Goal =>
    ({ id, tenant: 't', period: 'p', focus_area: area, title: `Mål ${id}`, owner_team: 'ledning', kind }) as Goal;
  const ind = (id: string, goalId: string): GoalIndicator =>
    ({ id, tenant: 't', goal: goalId, label: `Ind ${id}`, source: 'manual', unit: 'count', direction: 'higher', target: null }) as GoalIndicator;
  const entry = (indicator: string, status: string, quarter = 3): GoalStatusEntry =>
    ({ id: `${indicator}-${quarter}`, tenant: 't', indicator, quarter, status, value: null }) as GoalStatusEntry;
  const tree = buildGoalTree(
    [goal('g1', 'overall'), goal('g2', 'overall', 'kundvarde_kvalitet'), goal('g3', 'personal')],
    [ind('i1', 'g1'), ind('i2', 'g1'), ind('i3', 'g2'), ind('i4', 'g2'), ind('i5', 'g3')],
    [entry('i1', 'on_track'), entry('i2', 'delayed'), entry('i3', 'risk'), entry('i5', 'risk')]
  );
  const s = summarizeGoalsForHome(tree, 2026, 3);
  assert.equal(s.goals, 2);
  assert.equal(s.total, 4);
  assert.equal(s.reported, 3);
  assert.equal(s.healthPct, 33);
  assert.equal(s.rollup.unreported, 1);
  assert.deepEqual(s.attention.map((a) => a.indicator), ['Ind i3', 'Ind i2']);
  assert.equal(s.areas.length, 2);
  assert.equal(summarizeGoalsForHome(tree, 2026, 4).healthPct, null);
});

test('swedishCount', () => {
  assert.equal(swedishCount(1, 'sak', 'saker'), '1 sak');
  assert.equal(swedishCount(3, 'sak', 'saker'), '3 saker');
});

test('phaseAdvanceDays: ett inträde per rad i programfaserna, lead och paus räknas inte', () => {
  const rows = [
    { startup: 'a', phase: 'lead', entered_at: '2026-01-01' },
    { startup: 'a', phase: 'boost_chamber', entered_at: '2026-02-01 00:00:00.000Z' },
    { startup: 'a', phase: 'incubation', entered_at: '2026-06-01' },
    { startup: 'b', phase: 'prescale', entered_at: '2026-06-15' },
    { startup: 'b', phase: 'paus', entered_at: '2026-07-01' }
  ];
  assert.deepEqual(phaseAdvanceDays(rows), ['2026-02-01', '2026-06-01', '2026-06-15']);
  assert.deepEqual(phaseAdvanceDays(rows, { from: '2026-06-01', to: '2026-06-15' }), ['2026-06-01']);
});
