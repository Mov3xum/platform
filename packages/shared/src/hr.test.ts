import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  countWorkdays,
  easterSunday,
  formatDateRange,
  holidayName,
  isDateKey,
  isWorkday,
  isoWeekOf,
  mondayOf,
  toDateKey
} from './hr-calendar.ts';
import {
  ABSENCE_KINDS,
  ABSENCE_KIND_META,
  HR_DEFAULT_SETTINGS,
  absenceDeciders,
  absenceStatusLabel,
  canCancelAbsence,
  canViewEmployee,
  cleanHrText,
  findAbsenceOverlap,
  formatHrDays,
  formatHrSek,
  normalizeAbsence,
  normalizeEmployeeRecord,
  normalizeHrSettings,
  sickNoteNeeded,
  summarizeVacation,
  summarizeWellness,
  validateAbsenceClose,
  validateAbsenceInput,
  validateEmployeeInput,
  validateHrSettingsInput,
  validateHrUpload,
  validateWellnessInput,
  vacationEntitlement,
  vacationYearOf,
  vacationYearRange,
  wellnessDeciders,
  wellnessFits,
  type AbsenceRequest,
  type WellnessClaim
} from './hr.ts';

const U1 = 'user00000000001';
const U2 = 'user00000000002';
const U3 = 'user00000000003';

function absence(p: Partial<AbsenceRequest>): AbsenceRequest {
  return {
    id: 'abs000000000001',
    user: U1,
    kind: 'semester',
    start: '2026-07-06',
    end: '2026-07-10',
    days: 5,
    halfDay: false,
    status: 'approved',
    note: '',
    decidedBy: '',
    decidedAt: '',
    decisionNote: '',
    created: '',
    ...p
  };
}

test('kalender: påsk och rörliga helgdagar', () => {
  assert.equal(easterSunday(2026), '2026-04-05');
  assert.equal(easterSunday(2027), '2027-03-28');
  assert.equal(holidayName('2026-04-03'), 'Långfredagen');
  assert.equal(holidayName('2026-04-06'), 'Annandag påsk');
  assert.equal(holidayName('2026-05-14'), 'Kristi himmelsfärdsdag');
  assert.equal(holidayName('2026-06-19'), 'Midsommarafton');
  assert.equal(holidayName('2026-06-20'), 'Midsommardagen');
  assert.equal(holidayName('2026-10-31'), 'Alla helgons dag');
  assert.equal(holidayName('2026-07-01'), null);
});

test('kalender: arbetsdagar räknar inte helg, helgdag eller de tre aftnarna', () => {
  assert.equal(isWorkday('2026-07-06'), true); // måndag
  assert.equal(isWorkday('2026-07-04'), false); // lördag
  assert.equal(isWorkday('2026-12-24'), false); // julafton, torsdag
  assert.equal(isWorkday('2026-12-31'), false); // nyårsafton, torsdag
  assert.equal(countWorkdays('2026-07-06', '2026-07-10'), 5);
  assert.equal(countWorkdays('2026-07-06', '2026-07-19'), 10);
  // Påskveckan 2026: långfredag och annandag påsk faller bort.
  assert.equal(countWorkdays('2026-03-30', '2026-04-06'), 4);
  // Julveckan 2026: 21–23 dec är arbetsdagar, 24–26 inte.
  assert.equal(countWorkdays('2026-12-21', '2026-12-27'), 3);
  assert.equal(countWorkdays('2026-07-10', '2026-07-06'), 0);
});

test('kalender: datumnycklar, vecka och formatering', () => {
  assert.equal(isDateKey('2026-02-30'), false);
  assert.equal(isDateKey('2026-02-28'), true);
  assert.equal(isDateKey('26-02-28'), false);
  assert.equal(toDateKey('2026-03-02 00:00:00.000Z'), '2026-03-02');
  assert.equal(toDateKey(''), '');
  assert.equal(isoWeekOf('2026-01-01'), 1);
  assert.equal(isoWeekOf('2026-12-31'), 53);
  assert.equal(mondayOf('2026-07-09'), '2026-07-06');
  assert.equal(formatDateRange('2026-03-03', '2026-03-07'), '3–7 mars 2026');
  assert.equal(formatDateRange('2026-02-27', '2026-03-04'), '27 februari – 4 mars 2026');
  assert.equal(formatDateRange('2026-03-03', '2026-03-03'), '3 mars 2026');
});

test('text: personnummer maskas och text kapas', () => {
  assert.equal(cleanHrText('Ring 19850101-1234 i morgon', 100), 'Ring [borttaget] i morgon');
  assert.equal(cleanHrText('a'.repeat(50), 10).length, 10);
  assert.equal(formatHrDays(1), '1 dag');
  assert.equal(formatHrDays(12.5), '12,5 dagar');
  assert.equal(formatHrSek(1250).replace(/ /g, ' '), '1 250 kr');
  assert.equal(formatHrSek(349.5).replace(/ /g, ' '), '349,50 kr');
});

test('inställningar: standard är lagens minimum och inget friskvårdsbelopp', () => {
  assert.equal(HR_DEFAULT_SETTINGS.vacationDaysDefault, 25);
  assert.equal(HR_DEFAULT_SETTINGS.wellnessAmountSek, 0);
  const s = normalizeHrSettings({ vacation_days_default: 0, vacation_year_start_month: 4, hr_managers: [U1, 'x', U1] });
  assert.equal(s.vacationDaysDefault, 25);
  assert.equal(s.vacationYearStartMonth, 4);
  assert.deepEqual(s.hrManagers, [U1]);
  assert.equal(validateHrSettingsInput({ vacationDaysDefault: 20, vacationYearStartMonth: 1 }).ok, false);
  const ok = validateHrSettingsInput({ vacationDaysDefault: '30', vacationYearStartMonth: 1, wellnessAmountSek: '3 000', hrManagers: [U2] });
  assert.equal(ok.ok, true);
  if (ok.ok) {
    assert.equal(ok.value.wellnessAmountSek, 3000);
    assert.deepEqual(ok.value.hrManagers, [U2]);
  }
});

test('register: validering och vem som får se en person', () => {
  assert.equal(validateEmployeeInput({ user: U1, employmentType: 'x' }).ok, false);
  assert.equal(validateEmployeeInput({ user: U1, employmentType: 'tillsvidare', manager: U1 }).ok, false);
  assert.equal(
    validateEmployeeInput({ user: U1, employmentType: 'tillsvidare', startDate: '2026-05-01', endDate: '2026-04-01' }).ok,
    false
  );
  assert.equal(validateEmployeeInput({ user: U1, employmentType: 'tillsvidare', vacationDaysPerYear: 20 }).ok, false);
  const ok = validateEmployeeInput({
    user: U1,
    employmentType: 'tillsvidare',
    startDate: '2024-01-15',
    employmentPct: '80',
    manager: U2,
    vacationDaysPerYear: 30,
    vacationYears: { '2026': { saved: 3 }, bad: { saved: 1 } }
  });
  assert.equal(ok.ok, true);
  if (ok.ok) {
    assert.equal(ok.value.employmentPct, 80);
    assert.deepEqual(ok.value.vacationYears, { '2026': { saved: 3 } });
  }
  const record = { user: U1, manager: U2 };
  assert.equal(canViewEmployee(U1, false, record), true);
  assert.equal(canViewEmployee(U2, false, record), true);
  assert.equal(canViewEmployee(U3, false, record), false);
  assert.equal(canViewEmployee(U3, true, record), true);
  const n = normalizeEmployeeRecord({ id: 'r', user: U1, employment_type: 'okänd', employment_pct: 0 });
  assert.equal(n.employmentType, 'tillsvidare');
  assert.equal(n.employmentPct, 100);
});

test('semesterår: kalenderår och april–mars', () => {
  assert.equal(vacationYearOf('2026-02-10', 1), 2026);
  assert.equal(vacationYearOf('2026-02-10', 4), 2025);
  assert.equal(vacationYearOf('2026-04-01', 4), 2026);
  assert.deepEqual(vacationYearRange(2026, 4), { from: '2026-04-01', to: '2027-03-31' });
});

test('semester: tilldelning per år, person och standard', () => {
  const settings = { vacationDaysDefault: 25 };
  const base = { vacationDaysPerYear: 0, vacationYears: {} };
  assert.deepEqual(vacationEntitlement(base, settings, 2026), { entitled: 25, saved: 0, savedKnown: false, source: 'standard' });
  assert.equal(vacationEntitlement({ ...base, vacationDaysPerYear: 30 }, settings, 2026).entitled, 30);
  const withYear = { vacationDaysPerYear: 30, vacationYears: { '2026': { entitled: 28, saved: 4 } } };
  assert.deepEqual(vacationEntitlement(withYear, settings, 2026), { entitled: 28, saved: 4, savedKnown: true, source: 'year' });
});

test('semester: saldo skiljer på uttaget, bokat och väntande', () => {
  const ent = { entitled: 25, saved: 3, savedKnown: true, source: 'standard' as const };
  const list = [
    absence({ id: 'a1', start: '2026-02-16', end: '2026-02-20', days: 5 }),
    absence({ id: 'a2', start: '2026-07-06', end: '2026-07-24', days: 15 }),
    absence({ id: 'a3', start: '2026-10-26', end: '2026-10-27', days: 2, status: 'pending' }),
    absence({ id: 'a4', start: '2026-11-02', end: '2026-11-03', days: 2, status: 'declined' }),
    absence({ id: 'a5', kind: 'sjuk', start: '2026-03-02', end: '2026-03-03', days: 2 }),
    absence({ id: 'a6', start: '2025-07-06', end: '2025-07-10', days: 5 })
  ];
  const s = summarizeVacation(ent, list, 2026, 1, '2026-05-01');
  assert.equal(s.total, 28);
  assert.equal(s.taken, 5);
  assert.equal(s.booked, 15);
  assert.equal(s.pending, 2);
  assert.equal(s.remaining, 8);
});

test('ledighet: varje typ har komplett metadata', () => {
  for (const kind of ABSENCE_KINDS) {
    const meta = ABSENCE_KIND_META[kind];
    assert.ok(meta.label && meta.action && meta.description && meta.icon, kind);
    // Bara anmälningar (inte ansökningar) får sakna slutdatum.
    if (meta.openEnded) assert.equal(meta.needsApproval, false, kind);
  }
  assert.equal(ABSENCE_KIND_META.semester.usesVacation, true);
  assert.equal(ABSENCE_KIND_META.sjuk.needsApproval, false);
});

test('ledighet: validering', () => {
  const ctx = { today: '2026-05-04', vacationYearStartMonth: 1 as const };
  assert.equal(validateAbsenceInput({ kind: 'x' }, ctx).ok, false);
  assert.equal(validateAbsenceInput({ kind: 'semester', start: '2026-07-06' }, ctx).ok, false);
  assert.equal(validateAbsenceInput({ kind: 'semester', start: '2026-07-10', end: '2026-07-06' }, ctx).ok, false);
  // Bara helg ⇒ inga arbetsdagar.
  assert.equal(validateAbsenceInput({ kind: 'semester', start: '2026-07-04', end: '2026-07-05' }, ctx).ok, false);
  // Över årsskiftet ⇒ två semesterår.
  assert.equal(validateAbsenceInput({ kind: 'semester', start: '2026-12-28', end: '2027-01-05' }, ctx).ok, false);
  const sem = validateAbsenceInput({ kind: 'semester', start: '2026-07-06', end: '2026-07-10', note: ' Sommar ' }, ctx);
  assert.equal(sem.ok, true);
  if (sem.ok) {
    assert.equal(sem.value.days, 5);
    assert.equal(sem.value.status, 'pending');
    assert.equal(sem.value.note, 'Sommar');
  }
  const half = validateAbsenceInput({ kind: 'semester', start: '2026-07-06', end: '2026-07-10', halfDay: true }, ctx);
  assert.equal(half.ok && half.value.days, 0.5);
  assert.equal(half.ok && half.value.end, '2026-07-06');
  // Sjukanmälan utan slutdatum gäller direkt.
  const sick = validateAbsenceInput({ kind: 'sjuk', start: '2026-05-04' }, ctx);
  assert.equal(sick.ok, true);
  if (sick.ok) {
    assert.equal(sick.value.status, 'approved');
    assert.equal(sick.value.end, '');
    assert.equal(sick.value.days, 0);
  }
  // … men inte framåt i tiden.
  assert.equal(validateAbsenceInput({ kind: 'sjuk', start: '2026-05-20' }, ctx).ok, false);
  // För långt bak.
  assert.equal(validateAbsenceInput({ kind: 'sjuk', start: '2025-11-01', end: '2025-11-03' }, ctx).ok, false);
});

test('ledighet: krock, friskanmälan, läkarintyg och status', () => {
  const today = '2026-05-04';
  const list = [absence({ id: 'a1' }), absence({ id: 'a2', start: '2026-08-03', end: '2026-08-04', status: 'declined' })];
  assert.equal(findAbsenceOverlap(list, '2026-07-10', '2026-07-13', today)?.id, 'a1');
  assert.equal(findAbsenceOverlap(list, '2026-07-13', '2026-07-14', today), null);
  assert.equal(findAbsenceOverlap(list, '2026-08-03', '2026-08-04', today), null);
  assert.equal(findAbsenceOverlap(list, '2026-07-10', '2026-07-13', today, 'a1'), null);
  const open = absence({ id: 's1', kind: 'sjuk', start: '2026-04-27', end: '', days: 0 });
  // Pågående sjukfrånvaro krockar med i dag.
  assert.equal(findAbsenceOverlap([open], today, today, today)?.id, 's1');
  assert.equal(sickNoteNeeded(open, today), true);
  assert.equal(sickNoteNeeded(absence({ kind: 'sjuk', start: '2026-05-01', end: '' }), today), false);
  assert.equal(absenceStatusLabel(open), 'Pågår');
  assert.equal(absenceStatusLabel(absence({ kind: 'sjuk' })), 'Anmäld');
  assert.equal(absenceStatusLabel(absence({})), 'Godkänd');
  const closed = validateAbsenceClose(open, '2026-04-30', today);
  assert.equal(closed.ok, true);
  if (closed.ok) assert.equal(closed.value.days, 4);
  assert.equal(validateAbsenceClose(open, '2026-05-10', today).ok, false);
  assert.equal(validateAbsenceClose(absence({ kind: 'sjuk' }), '2026-04-30', today).ok, false);
});

test('ledighet: vem får återta och vem beslutar', () => {
  const today = '2026-05-04';
  const future = absence({ start: '2026-07-06' });
  const past = absence({ start: '2026-02-16', end: '2026-02-20' });
  assert.equal(canCancelAbsence(future, { isOwner: true, isHr: false }, today), true);
  assert.equal(canCancelAbsence(past, { isOwner: true, isHr: false }, today), false);
  assert.equal(canCancelAbsence(past, { isOwner: false, isHr: true }, today), true);
  assert.equal(canCancelAbsence(absence({ status: 'pending', start: '2026-02-16' }), { isOwner: true, isHr: false }, today), true);
  assert.equal(canCancelAbsence(absence({ status: 'declined' }), { isOwner: true, isHr: true }, today), false);
  assert.equal(canCancelAbsence(future, { isOwner: false, isHr: false }, today), false);
  // Aldrig personen själv; ledningen bara när ingen annan finns.
  assert.deepEqual(absenceDeciders({ employeeId: U1, managerId: U2, hrManagers: [U1, U3], leadIds: ['lead0000000001'] }), [U2, U3]);
  assert.deepEqual(absenceDeciders({ employeeId: U1, managerId: '', hrManagers: [U1], leadIds: [U1, U2] }), [U2]);
  assert.deepEqual(wellnessDeciders({ employeeId: U1, hrManagers: [U3], leadIds: [U2] }), [U3]);
});

test('normalisering: okända värden får säkra standardvärden', () => {
  const a = normalizeAbsence({ id: 'x', user: U1, kind: 'hittepå', status: 'nej', start_date: '2026-03-02 00:00:00.000Z', days: '2' });
  assert.equal(a.kind, 'annan');
  assert.equal(a.status, 'pending');
  assert.equal(a.start, '2026-03-02');
  assert.equal(a.days, 2);
});

function claim(p: Partial<WellnessClaim>): WellnessClaim {
  return {
    id: 'c1',
    user: U1,
    year: 2026,
    amountSek: 1000,
    receiptDate: '2026-03-01',
    description: 'Gymkort',
    status: 'approved',
    hasReceipt: true,
    decidedBy: '',
    decidedAt: '',
    decisionNote: '',
    created: '',
    ...p
  };
}

test('friskvård: saldo och tak', () => {
  const list = [
    claim({ id: 'c1', amountSek: 2000 }),
    claim({ id: 'c2', amountSek: 500, status: 'pending' }),
    claim({ id: 'c3', amountSek: 900, status: 'declined' }),
    claim({ id: 'c4', amountSek: 700, year: 2025 })
  ];
  const s = summarizeWellness(3000, list, 2026);
  assert.equal(s.approved, 2000);
  assert.equal(s.pending, 500);
  assert.equal(s.remaining, 500);
  assert.equal(wellnessFits(3000, list, 2026, 500).ok, true);
  assert.equal(wellnessFits(3000, list, 2026, 501).ok, false);
  // Kvittot som prövas räknas inte två gånger.
  assert.equal(wellnessFits(3000, list, 2026, 1000, 'c2').ok, true);
  // Inget bestämt belopp ⇒ inget ryms.
  assert.equal(wellnessFits(0, [], 2026, 1).ok, false);
});

test('friskvård: validering av kvitto och fil', () => {
  const ctx = { today: '2026-05-04' };
  assert.equal(validateWellnessInput({ receiptDate: '2026-06-01', amountSek: 100, description: 'Gym' }, ctx).ok, false);
  assert.equal(validateWellnessInput({ receiptDate: '2025-12-20', amountSek: 100, description: 'Gym' }, ctx).ok, false);
  assert.equal(
    validateWellnessInput({ receiptDate: '2025-12-20', amountSek: 100, description: 'Gym' }, { today: '2026-01-15' }).ok,
    true
  );
  assert.equal(validateWellnessInput({ receiptDate: '2026-03-01', amountSek: 0, description: 'Gym' }, ctx).ok, false);
  const ok = validateWellnessInput({ receiptDate: '2026-03-01', amountSek: '349,50', description: ' Simkort ' }, ctx);
  assert.equal(ok.ok, true);
  if (ok.ok) {
    assert.equal(ok.value.amountSek, 349.5);
    assert.equal(ok.value.year, 2026);
    assert.equal(ok.value.description, 'Simkort');
  }
  assert.equal(validateHrUpload({ type: '', size: 1000, name: 'kvitto.PDF' }).ok, true);
  assert.equal(validateHrUpload({ type: 'image/svg+xml', size: 1000, name: 'x.svg' }).ok, false);
  assert.equal(validateHrUpload({ type: 'application/pdf', size: 11 * 1024 * 1024, name: 'x.pdf' }).ok, false);
  assert.equal(validateHrUpload({ type: '', size: 10, name: 'avtal.docx' }).ok, false);
  assert.equal(validateHrUpload({ type: '', size: 10, name: 'avtal.docx' }, { allowOffice: true }).ok, true);
});
