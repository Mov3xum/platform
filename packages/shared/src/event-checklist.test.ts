import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  DEFAULT_EVENT_RULES,
  EVENT_ACTION_CAMPAIGN,
  EVENT_RULE_ACTIONS,
  EVENT_RULE_ACTION_BUTTON,
  EVENT_RULE_ACTION_LABELS,
  EVENT_RULE_ANCHORS,
  EVENT_RULE_ANCHOR_LABELS,
  EVENT_RULE_CONDITIONS,
  EVENT_RULE_CONDITION_LABELS,
  EVENT_RULE_KEY_PREFIX,
  buildEventChecklist,
  eventDateKey,
  eventDateLabel,
  eventStepDueLabel,
  planEventFollowups,
  summarizeEventChecklist,
  validateEventRuleInput,
  type EventChecklistTarget,
  type EventRule
} from './event-checklist.ts';
import { FOLLOWUP_TASK_KINDS } from './followup-rules.ts';
import { EVENT_TYPES } from './event-participants.ts';

const rules = (): EventRule[] => DEFAULT_EVENT_RULES.map((r, i) => ({ ...r, id: `r${i + 1}` }));
const ruleByName = (name: string) => rules().find((r) => r.name === name)!;

/** Frukostträff 2026-01-15 kl 08:00 svensk tid (UTC 07:00), slut 10:00. */
function target(over: Partial<EventChecklistTarget> = {}, event: Partial<EventChecklistTarget['event']> = {}): EventChecklistTarget {
  return {
    event: {
      id: 'e1',
      name: 'Frukostträff',
      type: 'mingle',
      status: 'planned',
      starts_at: '2026-01-15 07:00:00.000Z',
      ends_at: '2026-01-15 09:00:00.000Z',
      ...event
    },
    campaigns: [],
    surveys: [],
    ...over
  };
}

test('vokabulären är komplett: varje ankare, villkor och åtgärd har etikett; kampanjåtgärder pekar på mallar', () => {
  for (const a of EVENT_RULE_ANCHORS) assert.ok(EVENT_RULE_ANCHOR_LABELS[a]);
  for (const c of EVENT_RULE_CONDITIONS) assert.ok(EVENT_RULE_CONDITION_LABELS[c]);
  for (const a of EVENT_RULE_ACTIONS) {
    assert.ok(EVENT_RULE_ACTION_LABELS[a]);
    if (a !== 'none') assert.ok(EVENT_RULE_ACTION_BUTTON[a]);
  }
  for (const [action, c] of Object.entries(EVENT_ACTION_CAMPAIGN)) {
    assert.ok((EVENT_RULE_ACTIONS as readonly string[]).includes(action));
    assert.ok(['save_the_date', 'event_invite', 'reminder', 'confirmed_reminder', 'thank_you'].includes(c!.templateKey));
  }
});

test('standardreglerna går igenom valideringen och följer eventet från save the date till utfall', () => {
  assert.equal(DEFAULT_EVENT_RULES.length, 9);
  for (const r of DEFAULT_EVENT_RULES) {
    const v = validateEventRuleInput(r);
    assert.ok(v.ok, `${r.name}: ${v.ok ? '' : v.error}`);
    assert.ok((FOLLOWUP_TASK_KINDS as readonly string[]).includes(r.task_kind));
    assert.equal(r.event_type ?? null, null, 'standardreglerna är tenant-breda');
  }
  // Ordningen i tid: före eventet negativa dagar, efter positiva.
  assert.ok(DEFAULT_EVENT_RULES.filter((r) => r.anchor === 'event_start').every((r) => r.offset_days < 0));
  assert.ok(DEFAULT_EVENT_RULES.filter((r) => r.anchor === 'event_end').every((r) => r.offset_days > 0));
});

test('validateEventRuleInput: okänt ankare/villkor/åtgärd/eventtyp avvisas; tom eventtyp blir null', () => {
  const base = { name: 'X', offset_days: -3, repeat: 'once', task_title: 'T {{event}}', task_kind: 'prep', active: true };
  assert.equal(validateEventRuleInput({ ...base, anchor: 'nope', condition: 'always', action: 'none' }).ok, false);
  assert.equal(validateEventRuleInput({ ...base, anchor: 'event_start', condition: 'nope', action: 'none' }).ok, false);
  assert.equal(validateEventRuleInput({ ...base, anchor: 'event_start', condition: 'always', action: 'nope' }).ok, false);
  assert.equal(validateEventRuleInput({ ...base, anchor: 'event_start', condition: 'always', action: 'none', event_type: 'gala' }).ok, false);
  const ok = validateEventRuleInput({ ...base, anchor: 'event_start', condition: 'always', action: 'program', event_type: '' });
  assert.ok(ok.ok);
  if (ok.ok) {
    assert.equal(ok.value.event_type, null);
    assert.equal(ok.value.action, 'program');
  }
  const typed = validateEventRuleInput({ ...base, anchor: 'event_start', condition: 'always', action: 'none', event_type: EVENT_TYPES[0] });
  assert.ok(typed.ok && typed.value.event_type === EVENT_TYPES[0]);
});

test('eventDateKey räknar i svensk tid och tål PocketBase-formatet', () => {
  // 23:30 UTC den 14:e är 00:30 den 15:e i Stockholm (vintertid).
  assert.equal(eventDateKey('2026-01-14 23:30:00.000Z'), '2026-01-15');
  assert.equal(eventDateKey('2026-01-15T07:00:00.000Z'), '2026-01-15');
  assert.equal(eventDateKey(''), null);
  assert.equal(eventDateKey('inte ett datum'), null);
  assert.equal(eventDateLabel('2026-01-15'), '15 januari');
  assert.equal(eventDateLabel(null), '');
});

test('planen: stegen får datum relativt eventet, nycklar med prefixet ev: och titlar med eventets namn', () => {
  const plan = planEventFollowups({ targets: [target()], rules: rules() });
  assert.ok(plan.wanted.every((w) => w.key.startsWith(EVENT_RULE_KEY_PREFIX)));
  const invite = plan.wanted.find((w) => w.ruleId === ruleByName('Inbjudan').id)!;
  assert.equal(invite.dueDate, '2025-12-25');
  assert.equal(invite.title, 'Skicka inbjudan till Frukostträff');
  assert.equal(invite.eventId, 'e1');
  const thanks = plan.wanted.find((w) => w.ruleId === ruleByName('Tack & utvärdering').id)!;
  assert.equal(thanks.dueDate, '2026-01-16');
  const outcome = plan.wanted.find((w) => w.ruleId === ruleByName('Utfall till målen').id)!;
  assert.equal(outcome.dueDate, '2026-01-22');
  // Alla nio standardstegen är öppna för ett nytt event.
  assert.equal(plan.wanted.length, 9);
  assert.equal(plan.resolved.length, 0);
});

test('villkoren läser utskick, påminnelser, utvärdering och utfall — och stänger stegen', () => {
  const t = target(
    {
      campaigns: [
        { template_key: 'save_the_date', status: 'sent', sent_at: '2025-12-10 09:00:00.000Z' },
        { template_key: 'event_invite', status: 'scheduled', send_at: '2025-12-20 07:00:00.000Z' },
        { template_key: 'event_invite', status: 'draft' },
        { template_key: 'thank_you', status: 'cancelled' }
      ],
      surveys: [{ is_template: false, sent_at: null, send_at: null }]
    },
    { reminder_unanswered_sent_at: '2026-01-08 06:00:00.000Z', completed_at: '2026-01-15 12:00:00.000Z' }
  );
  const plan = planEventFollowups({ targets: [t], rules: rules() });
  const resolvedNames = plan.resolved.map((r) => ruleByName(rules().find((x) => x.id === r.ruleId)!.name).name);
  assert.deepEqual(resolvedNames.sort(), ['Inbjudan', 'Påminnelse', 'Save the date', 'Utfall till målen', 'Utvärdering kopplad'].sort());
  const wantedNames = plan.wanted.map((w) => rules().find((x) => x.id === w.ruleId)!.name);
  // Tack & utvärdering är kvar: utskicket är avbrutet och enkäten inte skickad.
  assert.ok(wantedNames.includes('Tack & utvärdering'));
  // Ett utkast räknas inte som skickad inbjudan — men den schemalagda gör det.
  assert.ok(!wantedNames.includes('Inbjudan'));
});

test('en inbjudan utanför kampanjmotorn (inbjudna rader) räknas också; enkätens schemalagda utskick stänger tack-steget', () => {
  const plan = planEventFollowups({
    targets: [target({ invitedCount: 12, surveys: [{ is_template: false, send_at: '2026-01-16 07:00:00.000Z' }] })],
    rules: rules()
  });
  const names = (list: typeof plan.wanted) => list.map((w) => rules().find((x) => x.id === w.ruleId)!.name);
  assert.ok(names(plan.resolved).includes('Inbjudan'));
  assert.ok(names(plan.resolved).includes('Tack & utvärdering'));
  assert.ok(names(plan.resolved).includes('Utvärdering kopplad'));
});

test('ankaret invite_sent ger inget förrän en inbjudan gått; ett inställt event stänger allt', () => {
  const rule: EventRule = {
    id: 'x',
    name: 'Följ upp inbjudan',
    anchor: 'invite_sent',
    offset_days: 5,
    repeat: 'once',
    condition: 'always',
    action: 'none',
    task_title: 'Följ upp svaren på {{event}}',
    task_kind: 'followup',
    active: true
  };
  const none = planEventFollowups({ targets: [target()], rules: [rule] });
  assert.equal(none.wanted.length + none.resolved.length, 0);
  const sent = planEventFollowups({
    targets: [target({ campaigns: [{ template_key: 'event_invite', status: 'sent', sent_at: '2025-12-20 07:00:00.000Z' }] })],
    rules: [rule]
  });
  assert.equal(sent.wanted[0]?.dueDate, '2025-12-25');

  const cancelled = planEventFollowups({ targets: [target({}, { status: 'cancelled' })], rules: rules() });
  assert.equal(cancelled.wanted.length, 0);
  assert.equal(cancelled.resolved.length, 9);
});

test('regler per eventtyp gäller bara den typen', () => {
  const r: EventRule = { ...ruleByName('Körschema & praktisk info'), id: 'p', event_type: 'pitch' };
  assert.equal(planEventFollowups({ targets: [target()], rules: [r] }).wanted.length, 0);
  assert.equal(planEventFollowups({ targets: [target({}, { type: 'pitch' })], rules: [r] }).wanted.length, 1);
});

test('buildEventChecklist: läge per steg ur villkor, kort och dagens datum; sammanfattningen pekar på nästa', () => {
  const t = target({ campaigns: [{ template_key: 'save_the_date', status: 'sent', sent_at: '2025-12-10 09:00:00.000Z' }] });
  const rs = rules();
  const inviteKey = `ev:${ruleByName('Inbjudan').id}:e1:0`;
  const programKey = `ev:${ruleByName('Körschema & praktisk info').id}:e1:0`;
  const steps = buildEventChecklist({
    target: t,
    rules: rs,
    tasks: [
      { id: 't1', rule_key: inviteKey, status: 'open', due_at: '2025-12-25' },
      { id: 't2', rule_key: programKey, status: 'done', due_at: '2026-01-12' }
    ],
    today: '2026-01-08'
  });
  assert.equal(steps.length, 9);
  // Sorterade i tid.
  assert.deepEqual(
    steps.map((s) => s.dueDate),
    [...steps.map((s) => s.dueDate)].sort()
  );
  const byName = (n: string) => steps.find((s) => s.ruleName === n)!;
  assert.equal(byName('Save the date').state, 'done');
  assert.equal(byName('Save the date').autoClosed, true);
  assert.equal(byName('Inbjudan').state, 'late');
  assert.equal(byName('Inbjudan').taskId, 't1');
  assert.equal(byName('Inbjudan').daysLeft, -14);
  assert.equal(byName('Påminnelse').state, 'today');
  assert.equal(byName('Körschema & praktisk info').state, 'done');
  assert.equal(byName('Körschema & praktisk info').autoClosed, false);
  assert.equal(byName('Incheckning förberedd').state, 'upcoming');
  assert.equal(byName('Inbjudan').action, 'invite');

  const summary = summarizeEventChecklist(steps);
  assert.equal(summary.total, 9);
  assert.equal(summary.done, 2);
  assert.equal(summary.late, 1);
  assert.equal(summary.today, 2);
  assert.equal(summary.next?.ruleName, 'Inbjudan');

  assert.equal(eventStepDueLabel(byName('Inbjudan')), '14 dagar sen');
  assert.equal(eventStepDueLabel(byName('Påminnelse')), 'I dag');
  assert.equal(eventStepDueLabel(byName('Save the date')), 'Klart');
  assert.match(eventStepDueLabel(byName('Incheckning förberedd')), /^om \d+ dagar$/);
});

test('autonoten säger när plattformen själv sköter steget', () => {
  const steps = buildEventChecklist({
    target: target({}, { remind_unanswered_days: 7 }),
    rules: rules(),
    tasks: [],
    today: '2026-01-01'
  });
  assert.equal(steps.find((s) => s.ruleName === 'Påminnelse')?.autoNote, 'Skickas automatiskt 7 dagar före');
  const sent = buildEventChecklist({
    target: target({}, { remind_unanswered_days: 7, reminder_unanswered_sent_at: '2026-01-08 06:00:00.000Z' }),
    rules: rules(),
    tasks: [],
    today: '2026-01-09'
  });
  const p = sent.find((s) => s.ruleName === 'Påminnelse')!;
  assert.equal(p.state, 'done');
  assert.equal(p.autoNote, 'Skickad automatiskt');
});
