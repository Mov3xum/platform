import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_HR_CHECKLISTS,
  HR_CHECKLIST_KINDS,
  canTickChecklistItem,
  checklistItemDue,
  checklistProgress,
  hrDocumentStatus,
  normalizeChecklistItems,
  normalizeHrDocument,
  policyAckState,
  safeHrLink,
  summarizeWorkEnv,
  validateChecklistTemplateInput,
  validateHrPolicyInput,
  validateSignerName,
  validateWorkEnvHandling,
  validateWorkEnvInput,
  workEnvNeedsAuthorityCheck,
  normalizeWorkEnvReport
} from './hr-flows.ts';
import {
  DEFAULT_REVIEW_QUESTIONS,
  canConfirmReview,
  normalizeHrReview,
  normalizeReviewAnswers,
  reviewForRole,
  reviewOverview,
  reviewRole,
  validateReviewCreate,
  validateReviewManagerUpdate
} from './hr-reviews.ts';
import { buildPayrollRows, payrollCsv, payrollCsvCell, summarizePayrollRows, validatePayrollPeriod } from './hr-payroll.ts';
import type { AbsenceRequest, WellnessClaim } from './hr.ts';

const U1 = 'user00000000001';
const U2 = 'user00000000002';

test('policy: länkar, validering och bekräftelse per version', () => {
  assert.equal(safeHrLink('https://movexum.se/policy'), 'https://movexum.se/policy');
  assert.equal(safeHrLink('/kunskapsbas'), '/kunskapsbas');
  assert.equal(safeHrLink('javascript:alert(1)'), '');
  assert.equal(safeHrLink('//ond.se'), '');
  assert.equal(safeHrLink('http://osaker.se'), '');
  assert.equal(validateHrPolicyInput({ title: 'AI-policy' }).ok, false);
  assert.equal(validateHrPolicyInput({ title: 'AI-policy', linkUrl: 'ftp://x' }).ok, false);
  const ok = validateHrPolicyInput({ title: ' AI-policy ', body: 'Så här använder vi AI.', requiresAck: true, active: 'true' });
  assert.equal(ok.ok, true);
  if (ok.ok) {
    assert.equal(ok.value.title, 'AI-policy');
    assert.equal(ok.value.requiresAck, true);
    assert.equal(ok.value.active, true);
  }
  const policy = { id: 'p1', version: 2, requiresAck: true };
  assert.equal(policyAckState(policy, []), 'missing');
  assert.equal(policyAckState(policy, [{ policy: 'p1', user: U1, version: 1, ackedAt: '' }]), 'outdated');
  assert.equal(policyAckState(policy, [{ policy: 'p1', user: U1, version: 2, ackedAt: '' }]), 'acked');
  assert.equal(policyAckState({ ...policy, requiresAck: false }, []), 'not_required');
});

test('checklistor: standardmallarna är kompletta', () => {
  for (const kind of HR_CHECKLIST_KINDS) {
    const t = DEFAULT_HR_CHECKLISTS.find((x) => x.kind === kind);
    assert.ok(t && t.items.length >= 5, kind);
    const ids = new Set(t!.items.map((i) => i.id));
    assert.equal(ids.size, t!.items.length, 'unika id:n');
    const again = normalizeChecklistItems(t!.items, { withState: false });
    assert.equal(again.length, t!.items.length);
    assert.deepEqual(again.map((i) => i.id), t!.items.map((i) => i.id));
  }
});

test('checklistor: normalisering, framsteg och vem som får bocka av', () => {
  const items = normalizeChecklistItems(
    [
      { id: 'a', title: ' Dator ', owner: 'hr', dueDays: '-5', done: true, doneBy: U1, doneAt: '2026-01-01' },
      { id: 'a', title: 'Samma id', owner: 'okänd' },
      { title: '' },
      'skräp'
    ],
    { withState: true }
  );
  assert.equal(items.length, 2);
  assert.equal(items[0].title, 'Dator');
  assert.equal(items[0].dueDays, -5);
  assert.equal(items[0].done, true);
  assert.notEqual(items[1].id, 'a');
  assert.equal(items[1].owner, 'hr');
  // En mall bär aldrig avbockning.
  assert.equal(normalizeChecklistItems([{ title: 'X', done: true }], { withState: false })[0].done, false);
  assert.deepEqual(checklistProgress(items), { done: 1, total: 2, pct: 50 });
  assert.equal(checklistItemDue('2026-03-02', 7), '2026-03-09');
  assert.equal(checklistItemDue('', 7), '');
  const none = { isEmployee: false, isManager: false, isHr: false };
  assert.equal(canTickChecklistItem({ owner: 'employee' }, { ...none, isEmployee: true }), true);
  assert.equal(canTickChecklistItem({ owner: 'manager' }, { ...none, isEmployee: true }), false);
  assert.equal(canTickChecklistItem({ owner: 'hr' }, { ...none, isManager: true }), false);
  assert.equal(canTickChecklistItem({ owner: 'manager' }, { ...none, isHr: true }), true);
  assert.equal(validateChecklistTemplateInput({ kind: 'onboarding', title: 'X' }).ok, false);
  assert.equal(validateChecklistTemplateInput({ kind: 'onboarding', title: 'Intro', items: [{ title: 'Punkt' }] }).ok, true);
});

test('dokument: status följer vilka signaturer som krävs och finns', () => {
  const sig = { name: 'Anna Andersson', user: U1, at: '2026-01-01', hash: 'h', intent: 'i' };
  const base = { requiresEmployeeSignature: true, requiresEmployerSignature: true, employeeSignature: null, employerSignature: null };
  assert.equal(hrDocumentStatus({ ...base, requiresEmployeeSignature: false, requiresEmployerSignature: false }), 'no_signature');
  assert.equal(hrDocumentStatus(base), 'awaiting_employee');
  assert.equal(hrDocumentStatus({ ...base, employeeSignature: sig }), 'awaiting_employer');
  assert.equal(hrDocumentStatus({ ...base, employeeSignature: sig, employerSignature: sig }), 'signed');
  assert.equal(validateSignerName('Anna').ok, false);
  assert.equal(validateSignerName('Anna 123').ok, false);
  assert.equal(validateSignerName('Anna Andersson').ok, true);
  const doc = normalizeHrDocument({ id: 'd', kind: 'hittepå', employee_signature: { name: 'A B', at: 'x', ip_hash: 'hemligt' } });
  assert.equal(doc.kind, 'ovrigt');
  // ip-hashen följer aldrig med ut ur lagret.
  assert.equal('ip_hash' in (doc.employeeSignature as object), false);
});

test('arbetsmiljö: validering, myndighetskontroll och sammanställning', () => {
  const ctx = { today: '2026-05-04' };
  assert.equal(validateWorkEnvInput({ kind: 'x' }, ctx).ok, false);
  assert.equal(validateWorkEnvInput({ kind: 'tillbud', title: 'Hal trappa', description: 'kort' }, ctx).ok, false);
  assert.equal(
    validateWorkEnvInput({ kind: 'tillbud', title: 'Hal trappa', description: 'Trappan var isig på morgonen.', occurredOn: '2026-06-01' }, ctx).ok,
    false
  );
  const ok = validateWorkEnvInput({ kind: 'tillbud', title: 'Hal trappa', description: 'Trappan var isig på morgonen.', anonymous: 'true' }, ctx);
  assert.equal(ok.ok, true);
  if (ok.ok) {
    assert.equal(ok.value.occurredOn, '2026-05-04');
    assert.equal(ok.value.severity, 'lag');
    assert.equal(ok.value.anonymous, true);
  }
  assert.equal(workEnvNeedsAuthorityCheck({ kind: 'olycka', severity: 'lag' }), true);
  assert.equal(workEnvNeedsAuthorityCheck({ kind: 'tillbud', severity: 'hog' }), true);
  assert.equal(workEnvNeedsAuthorityCheck({ kind: 'tillbud', severity: 'medel' }), false);
  assert.equal(workEnvNeedsAuthorityCheck({ kind: 'risk', severity: 'hog' }), false);
  assert.equal(validateWorkEnvHandling({ status: 'closed' }).ok, false);
  assert.equal(validateWorkEnvHandling({ status: 'closed', actions: 'Sandat och satt upp halkskydd.' }).ok, true);
  assert.equal(validateWorkEnvHandling({ status: 'action', dueDate: 'i morgon' }).ok, false);
  const reports = [
    normalizeWorkEnvReport({ id: '1', kind: 'tillbud', occurred_on: '2026-02-01', status: 'closed' }),
    normalizeWorkEnvReport({ id: '2', kind: 'risk', occurred_on: '2026-03-01', status: 'action', due_date: '2026-04-01' }),
    normalizeWorkEnvReport({ id: '3', kind: 'olycka', occurred_on: '2025-11-01', status: 'reported' })
  ];
  const s = summarizeWorkEnv(reports, 2026, '2026-05-04');
  assert.equal(s.total, 2);
  assert.equal(s.open, 2);
  assert.equal(s.overdue, 1);
  assert.equal(s.byKind.tillbud, 1);
  assert.equal(s.byKind.olycka, 0);
});

test('medarbetarsamtal: roller och vad varje part får se', () => {
  assert.ok(DEFAULT_REVIEW_QUESTIONS.length >= 5);
  const created = validateReviewCreate({ user: U1, scheduledOn: '2026-10-01' });
  assert.equal(created.ok, true);
  if (created.ok) assert.equal(created.value.questions.length, DEFAULT_REVIEW_QUESTIONS.length);
  assert.equal(validateReviewCreate({ user: U1, questions: [] }).ok, false);
  const review = normalizeHrReview({
    id: 'r1',
    user: U1,
    manager: U2,
    title: 'Samtal 2026',
    status: 'held',
    questions: [...DEFAULT_REVIEW_QUESTIONS],
    employee_answers: { q1: 'Bra år.', okänd: 'släpps' },
    employee_shared: false,
    manager_notes: 'Bara för chefen.',
    summary: 'Vi pratade om året.'
  });
  assert.deepEqual(review.employeeAnswers, { q1: 'Bra år.' });
  assert.equal(reviewRole(review, U1), 'employee');
  assert.equal(reviewRole(review, U2), 'manager');
  assert.equal(reviewRole(review, 'user00000000003'), 'none');
  assert.equal(reviewForRole(review, 'none'), null);
  // Chefens anteckningar når aldrig medarbetaren.
  assert.equal(reviewForRole(review, 'employee')!.managerNotes, '');
  // Förberedelsen når chefen först när den delats.
  assert.deepEqual(reviewForRole(review, 'manager')!.employeeAnswers, {});
  assert.deepEqual(reviewForRole({ ...review, employeeShared: true }, 'manager')!.employeeAnswers, { q1: 'Bra år.' });
  assert.equal(canConfirmReview(review, 'employee'), true);
  assert.equal(canConfirmReview(review, 'manager'), false);
  assert.equal(canConfirmReview({ ...review, status: 'planned' }, 'employee'), false);
  assert.equal(validateReviewManagerUpdate({ markHeld: true, summary: 'kort' }).ok, false);
  assert.equal(validateReviewManagerUpdate({ markHeld: true, summary: 'Vi gick igenom året och målen.' }).ok, true);
  assert.deepEqual(normalizeReviewAnswers({ q1: ' Hej 19850101-1234 ' }, DEFAULT_REVIEW_QUESTIONS), { q1: 'Hej [borttaget]' });
  const overview = reviewOverview([{ ...review, heldAt: '2026-10-02 10:00:00.000Z' }], [U1, U2]);
  assert.equal(overview[0].lastHeldOn, '2026-10-02');
  assert.equal(overview[1].status, 'none');
});

function abs(p: Partial<AbsenceRequest>): AbsenceRequest {
  return { id: 'a', user: U1, kind: 'semester', start: '2026-07-06', end: '2026-07-10', days: 5, halfDay: false, status: 'approved', note: '', decidedBy: '', decidedAt: '', decisionNote: '', created: '', ...p };
}
function claim(p: Partial<WellnessClaim>): WellnessClaim {
  return { id: 'c', user: U1, year: 2026, amountSek: 1200, receiptDate: '2026-06-20', description: 'Gymkort', status: 'approved', hasReceipt: true, decidedBy: U2, decidedAt: '2026-07-02 08:00:00.000Z', decisionNote: '', created: '', ...p };
}

test('löneunderlag: bara godkänt i perioden, dagar räknas inom perioden', () => {
  assert.equal(validatePayrollPeriod('2026-07-01', '2026-06-01').ok, false);
  assert.equal(validatePayrollPeriod('2026-07-01', '2026-07-31').ok, true);
  const people = new Map([[U1, { name: 'Anna Andersson', email: 'anna@exempel.se' }]]);
  const rows = buildPayrollRows({
    from: '2026-07-01',
    to: '2026-07-31',
    today: '2026-08-05',
    people,
    absences: [
      abs({ id: 'a1', start: '2026-06-29', end: '2026-07-03', days: 5 }), // tre dagar i juli
      abs({ id: 'a2', start: '2026-07-20', end: '2026-07-20', days: 0.5, halfDay: true }),
      abs({ id: 'a3', kind: 'sjuk', start: '2026-07-30', end: '', days: 0 }), // pågår: 30–31 juli
      abs({ id: 'a4', status: 'pending' }),
      abs({ id: 'a5', start: '2026-08-03', end: '2026-08-07' })
    ],
    claims: [claim({}), claim({ id: 'c2', status: 'pending' }), claim({ id: 'c3', decidedAt: '2026-08-02 08:00:00.000Z' })]
  });
  assert.equal(rows.length, 4);
  const byDetail = (d: string) => rows.find((r) => r.detail.startsWith(d));
  assert.equal(rows.filter((r) => r.type === 'Frånvaro').find((r) => r.from === '2026-07-01')!.days, 3);
  assert.equal(rows.find((r) => r.from === '2026-07-20')!.days, 0.5);
  assert.equal(byDetail('Sjukfrånvaro')!.days, 2);
  assert.equal(byDetail('Gymkort')!.amountSek, 1200);
  const s = summarizePayrollRows(rows);
  assert.equal(s.people, 1);
  assert.equal(s.absenceDays, 5.5);
  assert.equal(s.wellnessSek, 1200);
  const csv = payrollCsv(rows);
  assert.ok(csv.startsWith('﻿Person;E-post;Typ'));
  assert.ok(csv.includes('Anna Andersson;anna@exempel.se;Frånvaro;Semester;2026-07-01;2026-07-03;3;'));
  assert.ok(csv.includes('0,5'));
});

test('löneunderlag: formeltecken och citattecken neutraliseras', () => {
  assert.equal(payrollCsvCell('=SUM(A1)'), "'=SUM(A1)");
  assert.equal(payrollCsvCell('Gym; "pass"'), '"Gym; ""pass"""');
  assert.equal(payrollCsvCell(12.5), '12,5');
  assert.equal(payrollCsvCell(null), '');
});
