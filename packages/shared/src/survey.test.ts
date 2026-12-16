import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  SURVEY_KINDS,
  SURVEY_TEMPLATES,
  aggregateSurvey,
  surveyPublishChecklist,
  surveyPublishBlocked,
  surveyLinkProblem,
  computeNps,
  normalizeSurveyQuestions,
  validateSurveyAnswers,
  parseSurveyLinkRef,
  collectSurveyRecipients,
  defaultSurveySendAt,
  surveyLinkHref,
  surveyLinkRefParam,
  normalizeSurveyTemplateTargets,
  pickSurveyTemplateForEventType,
  type SurveyQuestion
} from './survey.ts';

const questions: SurveyQuestion[] = [
  { id: 'betyg', type: 'rating', prompt: 'Betyg', required: true },
  { id: 'nps', type: 'nps', prompt: 'NPS', required: false },
  { id: 'val', type: 'choice', prompt: 'Val', required: false, choices: ['A', 'B'] },
  { id: 'flera', type: 'multi_choice', prompt: 'Flera', required: false, choices: ['X', 'Y', 'Z'] },
  { id: 'jn', type: 'yes_no', prompt: 'JN', required: false },
  { id: 'text', type: 'long_text', prompt: 'Text', required: false }
];

test('normalize: släpper ogiltiga frågor och gör id:n unika', () => {
  const out = normalizeSurveyQuestions([
    { id: 'Bra!', type: 'rating', prompt: ' Hur bra? ', required: true },
    { id: 'Bra!', type: 'nps', prompt: 'Igen' },
    { type: 'okand', prompt: 'x' },
    { type: 'rating', prompt: '' },
    { type: 'choice', prompt: 'Ett val', choices: ['Bara ett'] },
    { type: 'choice', prompt: 'Två val', choices: ['A', ' A ', 'B', 3] },
    'skräp'
  ]);
  assert.deepEqual(out.map((x) => x.id), ['bra', 'bra-2', 'tva-val']);
  assert.equal(out[0].prompt, 'Hur bra?');
  assert.equal(out[0].required, true);
  assert.deepEqual(out[2].choices, ['A', 'B']);
  assert.deepEqual(normalizeSurveyQuestions('nej'), []);
});

test('validate: rensar okända nycklar och kräver obligatoriska', () => {
  const ok = validateSurveyAnswers(questions, { betyg: '4', okand: 'x', flera: ['X', 'X'] });
  assert.ok(ok.ok);
  if (ok.ok) assert.deepEqual(ok.answers, { betyg: 4, flera: ['X'] });

  const missing = validateSurveyAnswers(questions, { nps: 9 });
  assert.equal(missing.ok, false);
});

test('validate: avvisar värden utanför intervall/alternativ', () => {
  assert.equal(validateSurveyAnswers(questions, { betyg: 6 }).ok, false);
  assert.equal(validateSurveyAnswers(questions, { betyg: 3, nps: 11 }).ok, false);
  assert.equal(validateSurveyAnswers(questions, { betyg: 3, val: 'C' }).ok, false);
  assert.equal(validateSurveyAnswers(questions, { betyg: 3, flera: ['Q'] }).ok, false);
  assert.equal(validateSurveyAnswers(questions, { betyg: 3, jn: 'kanske' }).ok, false);
  assert.equal(validateSurveyAnswers([{ ...questions[0], required: false }], {}).ok, false);
});

test('nps: promoters minus detractors', () => {
  const r = computeNps([10, 9, 8, 7, 6, 0]);
  assert.deepEqual(r, { score: 0, promoters: 2, passives: 2, detractors: 2, total: 6 });
  assert.equal(computeNps([]).score, null);
  assert.equal(computeNps([10, 10, 9]).score, 100);
});

test('aggregate: medel, fördelning och fritext', () => {
  const s = aggregateSurvey(questions, [
    { betyg: 5, nps: 10, val: 'A', flera: ['X', 'Y'], jn: 'yes', text: 'Bra' },
    { betyg: 3, nps: 4, val: 'A', flera: ['Y'], jn: 'no' }
  ]);
  assert.equal(s.responses, 2);
  const by = Object.fromEntries(s.questions.map((x) => [x.id, x]));
  assert.equal(by.betyg.average, 4);
  assert.equal(by.betyg.distribution?.find((d) => d.label === '5')?.count, 1);
  assert.equal(by.nps.nps?.score, 0);
  assert.equal(by.val.distribution?.find((d) => d.label === 'A')?.count, 2);
  assert.equal(by.flera.distribution?.find((d) => d.label === 'Y')?.count, 2);
  assert.equal(by.jn.distribution?.[0].count, 1);
  assert.deepEqual(by.text.texts, ['Bra']);
  assert.equal(by.text.answered, 1);
});

test('mallar: alla typer har giltiga, normaliserade frågor', () => {
  for (const kind of SURVEY_KINDS) {
    const t = SURVEY_TEMPLATES[kind];
    assert.equal(normalizeSurveyQuestions(t.questions).length, t.questions.length, kind);
  }
});

test('länkreferens: tolkar bara kända typer och ofarliga id:n', () => {
  assert.deepEqual(parseSurveyLinkRef('event:abc123'), { kind: 'event', id: 'abc123' });
  assert.equal(parseSurveyLinkRef('users:abc'), null);
  assert.equal(parseSurveyLinkRef('event:'), null);
  assert.equal(parseSurveyLinkRef('event:a b'), null);
  assert.equal(parseSurveyLinkRef(42), null);
  const ref = parseSurveyLinkRef('annual_wheel:x1')!;
  assert.equal(surveyLinkRefParam(ref), 'annual_wheel:x1');
  assert.equal(surveyLinkHref(ref), '/arshjul?item=x1');
  assert.equal(surveyLinkHref({ kind: 'compass_module', id: 'm' }, 'slug-x'), '/startupkompassen/admin/modules/slug-x');
  assert.equal(surveyLinkHref({ kind: 'compass_module', id: 'm' }), '/startupkompassen/admin/modules');
});

test('mottagare: giltiga, dedupliserade, gemener', () => {
  const r = collectSurveyRecipients([
    { email: ' Anna@Example.se ' },
    { email: 'anna@example.se' },
    { email: 'ogiltig' },
    { email: '' },
    { email: null },
    { email: 'b@c.io' }
  ]);
  assert.deepEqual(r, ['anna@example.se', 'b@c.io']);
});

test('utskickstid: 09:00 svensk tid dagen efter eventets slut', () => {
  // Sommartid: 2026-06-10 18:00 svensk tid = 16:00Z → 11 juni 09:00 = 07:00Z
  const at = defaultSurveySendAt({ ends_at: '2026-06-10T16:00:00.000Z' });
  assert.equal(at?.toISOString(), '2026-06-11T07:00:00.000Z');
  // Vintertid, bara start: 2026-01-20 23:30 svensk tid = 22:30Z
  const w = defaultSurveySendAt({ starts_at: '2026-01-20T22:30:00.000Z' });
  assert.equal(w?.toISOString(), '2026-01-21T08:00:00.000Z');
  assert.equal(defaultSurveySendAt({}), null);
  assert.equal(defaultSurveySendAt({ starts_at: 'nej' }), null);
});

test('normalizeSurveyTemplateTargets behåller bara kända eventtyper i fast ordning', () => {
  assert.deepEqual(normalizeSurveyTemplateTargets(['mingle', 'pitch', 'okänd', 'pitch']), ['pitch', 'mingle']);
  assert.deepEqual(normalizeSurveyTemplateTargets('workshop'), ['workshop']);
  assert.deepEqual(normalizeSurveyTemplateTargets(null), []);
});

test('pickSurveyTemplateForEventType väljer första matchande mallen i namnordning', () => {
  const templates = [
    { id: 'b', name: 'Öppet hus', template_for: ['mingle'] },
    { id: 'a', name: 'Frukostträff', template_for: ['mingle', 'pitch'] },
    { id: 'c', name: 'Workshop', template_for: ['workshop'] }
  ];
  assert.equal(pickSurveyTemplateForEventType(templates, 'mingle'), 'a');
  assert.equal(pickSurveyTemplateForEventType(templates, 'workshop'), 'c');
  assert.equal(pickSurveyTemplateForEventType(templates, 'hack'), null);
  assert.equal(pickSurveyTemplateForEventType(templates, 'nope'), null);
});

// ── § 72: nya frågetyper, villkor, sidor, urval och anonymitetsregeln ───────

import {
  SURVEY_MIN_GROUP as MIN_GROUP,
  canManageSurveyAudience as canManage,
  filterSurveyResponses as filterRows,
  isSurveyQuestionVisible as visible,
  normalizeSurveyAudience as normAudience,
  parseSurveyResultFilter as parseFilter,
  splitSurveyPages as pagesOf,
  surveyAnonymityGate as gateOf,
  surveyHeadline as headlineOf,
  aggregateSurvey as aggregate72,
  normalizeSurveyQuestions as normalize72,
  validateSurveyAnswers as validate72
} from './survey.ts';

const Q72 = normalize72([
  { id: 'del-1', type: 'section', prompt: 'Del ett', help: 'Om arbetet', required: true },
  { id: 'trivs', type: 'yes_no', prompt: 'Trivs du?', required: true },
  { id: 'varfor', type: 'long_text', prompt: 'Varför inte?', required: true, show_if: { question: 'trivs', values: ['no'] } },
  {
    id: 'arbete',
    type: 'matrix',
    prompt: 'Hur väl stämmer påståendena?',
    required: true,
    scale_max: 5,
    low_label: 'Inte alls',
    high_label: 'Helt',
    rows: [{ id: 'mening', label: 'Meningsfullt' }, 'Rimlig belastning']
  },
  { id: 'del-2', type: 'section', prompt: 'Del två' },
  { id: 'stress', type: 'scale', prompt: 'Hur stressad är du?', scale_max: 7, low_label: 'Inte alls', high_label: 'Mycket' },
  { id: 'kanal', type: 'choice', prompt: 'Kontor?', choices: ['Gävle', 'Sandviken'] }
]);

test('normalisering: avsnitt, matris, skala och villkor behålls i rätt form', () => {
  assert.equal(Q72.length, 7);
  const section = Q72[0]!;
  assert.equal(section.type, 'section');
  assert.equal(section.required, false, 'ett avsnitt är aldrig obligatoriskt');
  assert.equal(section.help, 'Om arbetet');
  const matrix = Q72.find((q) => q.id === 'arbete')!;
  assert.deepEqual(matrix.rows, [
    { id: 'mening', label: 'Meningsfullt' },
    { id: 'rimlig-belastning', label: 'Rimlig belastning' }
  ]);
  assert.equal(matrix.scale_max, 5);
  assert.equal(Q72.find((q) => q.id === 'stress')!.scale_max, 7);
  assert.deepEqual(Q72.find((q) => q.id === 'varfor')!.show_if, { question: 'trivs', values: ['no'] });
});

test('normalisering: ogiltiga villkor och tomma matriser tas bort', () => {
  const qs = normalize72([
    { id: 'a', type: 'long_text', prompt: 'A', show_if: { question: 'b', values: ['yes'] } }, // pekar framåt
    { id: 'b', type: 'yes_no', prompt: 'B' },
    { id: 'c', type: 'long_text', prompt: 'C', show_if: { question: 'b', values: ['kanske'] } }, // okänt värde
    { id: 'd', type: 'long_text', prompt: 'D', show_if: { question: 'a', values: ['x'] } }, // fritext styr inte
    { id: 'm', type: 'matrix', prompt: 'Tom matris', rows: [] },
    { id: 's', type: 'scale', prompt: 'Skala', scale_max: 99 }
  ]);
  assert.deepEqual(qs.map((q) => q.id), ['a', 'b', 'c', 'd', 's']);
  assert.ok(qs.every((q) => !q.show_if));
  assert.equal(qs.find((q) => q.id === 's')!.scale_max, 5, 'okänd skala faller tillbaka på 1–5');
});

test('villkor: en dold obligatorisk fråga krävs inte, och ett insmugglat svar kastas', () => {
  const yes = validate72(Q72, { trivs: 'yes', varfor: 'smyger in', arbete: { mening: 5, 'rimlig-belastning': 4 } });
  assert.equal(yes.ok, true);
  if (yes.ok) assert.equal(yes.answers.varfor, undefined);
  const no = validate72(Q72, { trivs: 'no', arbete: { mening: 2, 'rimlig-belastning': 1 } });
  assert.equal(no.ok, false, 'följdfrågan är obligatorisk när den visas');
  const noOk = validate72(Q72, { trivs: 'no', varfor: 'För mycket att göra', arbete: { mening: 2, 'rimlig-belastning': 1 } });
  assert.equal(noOk.ok, true);
  assert.equal(visible(Q72.find((q) => q.id === 'varfor')!, { trivs: 'no' }), true);
  assert.equal(visible(Q72.find((q) => q.id === 'varfor')!, {}), false);
});

test('matris och skala: värden utanför skalan avvisas, okända rader släpps, alla rader krävs', () => {
  assert.equal(validate72(Q72, { trivs: 'yes', arbete: { mening: 6, 'rimlig-belastning': 3 } }).ok, false);
  assert.equal(validate72(Q72, { trivs: 'yes', arbete: { mening: 3 } }).ok, false, 'obligatorisk matris kräver alla rader');
  assert.equal(validate72(Q72, { trivs: 'yes', arbete: 'text' }).ok, false);
  const ok = validate72(Q72, { trivs: 'yes', arbete: { mening: 3, 'rimlig-belastning': 4, okand: 5 }, stress: '7' });
  assert.equal(ok.ok, true);
  if (ok.ok) {
    assert.deepEqual(ok.answers.arbete, { mening: 3, 'rimlig-belastning': 4 });
    assert.equal(ok.answers.stress, 7);
  }
  assert.equal(validate72(Q72, { trivs: 'yes', arbete: { mening: 3, 'rimlig-belastning': 4 }, stress: 8 }).ok, false);
});

test('sidor: varje avsnitt börjar en ny sida; utan avsnitt en sida', () => {
  const pages = pagesOf(Q72);
  assert.equal(pages.length, 2);
  assert.equal(pages[0]![0]!.id, 'del-1');
  assert.equal(pages[1]![0]!.id, 'del-2');
  assert.equal(pagesOf(Q72.filter((q) => q.type !== 'section')).length, 1);
  assert.equal(pagesOf([]).length, 0);
});

test('sammanställning: matris per rad, skala med egen maxgräns, avsnitt räknas inte', () => {
  const rows = [
    { trivs: 'yes', arbete: { mening: 5, 'rimlig-belastning': 3 }, stress: 2, bra: 'b' },
    { trivs: 'no', varfor: 'Ö', arbete: { mening: 3, 'rimlig-belastning': 1 }, stress: 6 },
    { trivs: 'no', varfor: 'A', arbete: { mening: 4 } }
  ];
  const sum = aggregate72(Q72, rows, { sortTexts: true });
  assert.ok(!sum.questions.some((q) => q.type === 'section'));
  const m = sum.questions.find((q) => q.id === 'arbete')!;
  assert.equal(m.answered, 3);
  assert.equal(m.rows![0]!.average, 4);
  assert.equal(m.rows![1]!.answered, 2);
  assert.equal(m.rows![1]!.average, 2);
  assert.equal(m.average, 3.2); // (5+3+4+3+1)/5
  const s = sum.questions.find((q) => q.id === 'stress')!;
  assert.equal(s.scaleMax, 7);
  assert.equal(s.distribution!.length, 7);
  assert.equal(s.average, 4);
  // Interna enkäter: fritext i bokstavsordning, inte i den ordning svaren kom in.
  assert.deepEqual(sum.questions.find((q) => q.id === 'varfor')!.texts, ['A', 'Ö']);
  const head = headlineOf(sum);
  assert.equal(head.overall, null);
  assert.equal(head.index, Math.round((((3.2 - 1) / 4) * 100 + ((4 - 1) / 6) * 100) / 2));
});

test('urval: period, kanal och svar på en val-fråga; ogiltiga parametrar släpps', () => {
  const rows = [
    { answers: { kanal: 'Gävle', trivs: 'yes' }, channel: 'intern', created: '2026-12-01 10:00:00.000Z' },
    { answers: { kanal: 'Sandviken', trivs: 'no' }, channel: 'qr', created: '2026-12-10 10:00:00.000Z' },
    { answers: { kanal: 'Gävle', trivs: 'no' }, channel: 'intern', created: '2026-12-20 10:00:00.000Z' }
  ];
  const f = parseFilter(Q72, { fran: '2026-12-05', till: '2026-12-31', kanal: 'intern', fraga: 'kanal', svar: 'Gävle' });
  assert.deepEqual(f, { from: '2026-12-05', to: '2026-12-31', channel: 'intern', segment: { question: 'kanal', value: 'Gävle' } });
  assert.equal(filterRows(rows, f).length, 1);
  assert.equal(filterRows(rows, { segment: { question: 'trivs', value: 'no' } }).length, 2);
  assert.deepEqual(parseFilter(Q72, { fran: 'igår', kanal: 'a b', fraga: 'kanal', svar: 'Uppsala' }), {});
  assert.deepEqual(parseFilter(Q72, { fraga: 'varfor', svar: 'x' }), {}, 'fritext kan inte vara urval');
});

test('anonymitetsregeln: interna enkäter visas från fem svar och urval bara när resten också är fem', () => {
  assert.equal(MIN_GROUP, 5);
  assert.equal(gateOf('external', 1, 1, false).ok, true, 'enkäter till deltagare visas alltid');
  assert.equal(gateOf('staff', 4, 4, false).ok, false);
  assert.equal(gateOf('staff', 5, 5, false).ok, true);
  assert.equal(gateOf('staff', 12, 4, true).ok, false, 'för litet urval');
  assert.equal(gateOf('staff', 12, 9, true).ok, false, 'resten (3) går att räkna fram');
  assert.equal(gateOf('staff', 12, 6, true).ok, true);
  assert.equal(gateOf('staff', 12, 12, true).ok, true, 'urvalet är alla — ingen rest att räkna fram');
});

test('målgrupp och behörighet: interna enkäter hanteras bara av ledningen', () => {
  assert.equal(normAudience('staff'), 'staff');
  assert.equal(normAudience(undefined), 'external');
  assert.equal(normAudience('något annat'), 'external');
  assert.equal(canManage(['coach'], 'external'), true);
  assert.equal(canManage(['coach'], 'staff'), false);
  assert.equal(canManage(['mentor'], 'external'), false);
  assert.equal(canManage(['incubator_lead'], 'staff'), true);
  assert.equal(canManage(['admin'], 'staff'), true);
  assert.equal(canManage(undefined, 'external'), false);
});

test('surveyPublishChecklist: blockerar utan frågor och för mallar, varnar för ofullständiga', () => {
  const ok = surveyPublishChecklist({
    questions: [{ prompt: 'Hur trivs du?', type: 'rating' }],
    isTemplate: false,
    welcomeTitle: 'Medarbetarenkät'
  });
  assert.equal(surveyPublishBlocked(ok), false);
  assert.ok(ok.every((c) => c.ok));

  const none = surveyPublishChecklist({ questions: [{ prompt: '  ', type: 'rating' }], isTemplate: false, welcomeTitle: '' });
  assert.equal(surveyPublishBlocked(none), true);
  assert.equal(none.find((c) => c.key === 'incomplete')!.ok, false);
  assert.equal(none.find((c) => c.key === 'title')!.blocking, false);

  const choice = surveyPublishChecklist({
    questions: [
      { prompt: 'Välj', type: 'choice', choices: ['A', ' '] },
      { prompt: 'Fritt', type: 'long_text' }
    ],
    isTemplate: false,
    welcomeTitle: 'x'
  });
  assert.equal(surveyPublishBlocked(choice), false, 'en hel fråga räcker');
  assert.match(choice.find((c) => c.key === 'incomplete')!.label, /1 ofullständig fråga/);

  const tpl = surveyPublishChecklist({ questions: [{ prompt: 'q', type: 'rating' }], isTemplate: true, welcomeTitle: 'x' });
  assert.equal(surveyPublishBlocked(tpl), true);
});

test('surveyLinkProblem: bara en publicerad enkät med frågor får skickas', () => {
  const base = { is_active: true, is_template: false, questionCount: 3, public_slug: 'abc' };
  assert.equal(surveyLinkProblem(base), null);
  assert.match(surveyLinkProblem({ ...base, is_active: false })!, /inte publicerad/);
  assert.match(surveyLinkProblem({ ...base, is_template: true })!, /mall/);
  assert.match(surveyLinkProblem({ ...base, questionCount: 0 })!, /inga frågor/);
  assert.match(surveyLinkProblem({ ...base, public_slug: '' })!, /publik länk/);
});
