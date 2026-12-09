import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  anonymizeStudent,
  canTransitionInterest,
  canTransitionNeed,
  countNeedsByKind,
  formatTalentDate,
  isNewTalentNeed,
  matchesTalentSearch,
  needDeadlineInfo,
  needPeriodShort,
  parseTalentBoardDesign,
  isPrimaryNeedTransition,
  needContentChanged,
  needTransitionLabel,
  needTransitionsFor,
  cleanTalentText,
  interestRevealsContact,
  isStudentProfileExpired,
  publicCompanyLabel,
  rankNeedsForStudent,
  rankStudentsForNeed,
  sanitizeNeedTags,
  sanitizeStudentTags,
  scoreTalentPair,
  studentProfileExpiresAt,
  uncoveredNeedTags,
  validateStudentProfileInput,
  validateTalentNeedInput,
  mostUsedTags,
  studentProfileChecklist,
  TALENT_NEED_KINDS,
  TALENT_NEED_KIND_HINTS,
  TALENT_NEED_KIND_LABELS,
  type RankableNeed,
  type RankableStudent
} from './talent';

const need: RankableNeed = {
  id: 'need1',
  kind: 'exjobb',
  tags: ['react', 'typescript', 'ux'],
  starts_at: '2027-01-15',
  ends_at: '2027-06-15',
  location: 'Gävle',
  work_mode: 'hybrid',
  status: 'published'
};

const student = (over: Partial<RankableStudent>): RankableStudent => ({
  id: 's',
  tags: [],
  seeking: ['exjobb'],
  available_from: '2027-01-01',
  location: 'Gävle',
  remote_ok: false,
  searchable: true,
  status: 'active',
  ...over
});

test('validateTalentNeedInput: kräver rubrik, typ, beskrivning och taggar; städar fritext', () => {
  const bad = validateTalentNeedInput({ title: 'Ex', kind: 'exjobb' });
  assert.equal(bad.ok, false);
  const ok = validateTalentNeedInput({
    title: '  Exjobb inom UX  ',
    kind: 'exjobb',
    description: 'Vi söker en student som vill göra sitt examensarbete hos oss 19900101-1234.',
    tags: '#React, TypeScript, ux, react',
    starts_at: '2027-01-15',
    ends_at: '2027-06-15',
    supervisor: 'on',
    anonymous: false
  });
  assert.equal(ok.ok, true);
  if (!ok.ok) return;
  assert.equal(ok.value.title, 'Exjobb inom UX');
  assert.deepEqual(ok.value.tags, ['react', 'typescript', 'ux']);
  assert.ok(ok.value.description.includes('[REDACTED]'));
  assert.equal(ok.value.supervisor, true);
  assert.equal(ok.value.compensation, 'negotiable');
  const wrongPeriod = validateTalentNeedInput({ ...ok.value, ends_at: '2026-01-01' });
  assert.equal(wrongPeriod.ok, false);
});

test('validateStudentProfileInput: e-post, nivå, taggar och vad hen söker krävs; LinkedIn måste vara https', () => {
  const base = {
    first_name: 'Anna',
    last_name: 'Svensson',
    email: 'Anna@Example.COM ',
    university: 'Högskolan i Gävle',
    program: 'Datavetenskap',
    level: 'master',
    graduation_year: '2027',
    tags: [{ tag: 'React', level: 'strong' }, { tag: 'sql', level: 'nope' }],
    seeking: ['exjobb', 'exjobb', 'okänt'],
    linkedin_url: 'https://www.linkedin.com/in/anna'
  };
  const ok = validateStudentProfileInput(base);
  assert.equal(ok.ok, true);
  if (!ok.ok) return;
  assert.equal(ok.value.email, 'anna@example.com');
  assert.deepEqual(ok.value.tags, [
    { tag: 'react', level: 'strong' },
    { tag: 'sql', level: 'contribute' }
  ]);
  assert.deepEqual(ok.value.seeking, ['exjobb']);
  assert.equal(ok.value.graduation_year, 2027);
  assert.equal(validateStudentProfileInput({ ...base, email: 'nope' }).ok, false);
  assert.equal(validateStudentProfileInput({ ...base, linkedin_url: 'http://x' }).ok, false);
  assert.equal(validateStudentProfileInput({ ...base, tags: [] }).ok, false);
});

test('sanitize: personnummer-mönster avvisas i taggar, kontrolltecken strippas i text', () => {
  assert.deepEqual(sanitizeNeedTags(['19900101-1234', 'Node JS']), ['node-js']);
  assert.deepEqual(sanitizeStudentTags(['#Figma']), [{ tag: 'figma', level: 'contribute' }]);
  assert.equal(cleanTalentText('hej\u0000 där', 10), 'hej där');
});

test('scoreTalentPair: hashtag-träff viktas med nivå, typ och period ger poäng, skälen är läsbara', () => {
  const strong = student({ id: 'a', tags: [{ tag: 'react', level: 'expert' }, { tag: 'ux', level: 'contribute' }] });
  const weak = student({ id: 'b', tags: [{ tag: 'react', level: 'contribute' }] });
  const a = scoreTalentPair(need, strong);
  const b = scoreTalentPair(need, weak);
  assert.ok(a.score > b.score);
  assert.deepEqual(a.matchedTags, ['react', 'ux']);
  assert.deepEqual(a.missingTags, ['typescript']);
  assert.ok(a.reasons.includes('2 av 3 hashtags'));
  assert.ok(a.reasons.includes('söker examensarbete'));
  assert.ok(a.reasons.includes('tillgänglig från start'));
  assert.ok(a.reasons.includes('samma ort'));
});

test('rankStudentsForNeed: bara aktiva + sökbara, minst en träff, sorterat fallande, exkluderar redan föreslagna', () => {
  const list = [
    student({ id: 'paused', status: 'paused', tags: [{ tag: 'react', level: 'expert' }] }),
    student({ id: 'hidden', searchable: false, tags: [{ tag: 'react', level: 'expert' }] }),
    student({ id: 'none', tags: [{ tag: 'java', level: 'expert' }], seeking: ['praktik'] }),
    student({ id: 'good', tags: [{ tag: 'react', level: 'strong' }, { tag: 'typescript', level: 'strong' }] }),
    student({ id: 'okish', tags: [{ tag: 'ux', level: 'contribute' }] }),
    student({ id: 'already', tags: [{ tag: 'react', level: 'expert' }] })
  ];
  const ranked = rankStudentsForNeed(need, list, { exclude: new Set(['already']) });
  assert.deepEqual(
    ranked.map((r) => r.item.id),
    ['good', 'okish']
  );
});

test('rankNeedsForStudent: bara publicerade behov', () => {
  const s = student({ id: 'x', tags: [{ tag: 'react', level: 'strong' }] });
  const ranked = rankNeedsForStudent(s, [need, { ...need, id: 'draft', status: 'draft' }]);
  assert.deepEqual(ranked.map((r) => r.item.id), ['need1']);
});

test('uncoveredNeedTags: taggar ingen sökbar student har', () => {
  assert.deepEqual(uncoveredNeedTags(need, [student({ tags: [{ tag: 'react', level: 'strong' }] })]), ['typescript', 'ux']);
});

test('statusövergångar: studenten styr förslag och tillbakadragande, bolaget dialog/match, Movexum allt', () => {
  assert.equal(canTransitionInterest('proposed', 'new', 'student'), true);
  assert.equal(canTransitionInterest('proposed', 'declined', 'student'), true);
  assert.equal(canTransitionInterest('proposed', 'new', 'company'), false);
  assert.equal(canTransitionInterest('new', 'dialogue', 'company'), true);
  assert.equal(canTransitionInterest('new', 'matched', 'student'), false);
  assert.equal(canTransitionInterest('new', 'withdrawn', 'student'), true);
  assert.equal(canTransitionInterest('declined', 'new', 'staff'), true);
  assert.equal(canTransitionInterest('declined', 'new', 'company'), false);
  assert.equal(canTransitionInterest('new', 'withdrawn', 'staff'), false);
  assert.equal(interestRevealsContact('proposed'), false);
  assert.equal(interestRevealsContact('new'), true);
});

test('behovets statusbyten: bolaget kan aldrig publicera själv', () => {
  assert.equal(canTransitionNeed('draft', 'pending_review', 'company'), true);
  assert.equal(canTransitionNeed('draft', 'published', 'company'), false);
  assert.equal(canTransitionNeed('pending_review', 'published', 'staff'), true);
  assert.equal(canTransitionNeed('published', 'paused', 'company'), true);
  assert.equal(canTransitionNeed('paused', 'published', 'company'), true);
});

test('behovets statusbyten: Movexum skickar aldrig "till granskning" och har fasta steg', () => {
  for (const from of ['draft', 'published', 'paused', 'closed'] as const) {
    assert.equal(canTransitionNeed(from, 'pending_review', 'staff'), false, `staff ${from} → granskning`);
  }
  assert.deepEqual(needTransitionsFor('draft', 'staff'), ['published', 'closed']);
  assert.deepEqual(needTransitionsFor('pending_review', 'staff'), ['published', 'draft', 'closed']);
  assert.deepEqual(needTransitionsFor('published', 'staff'), ['paused', 'draft', 'closed']);
  assert.deepEqual(needTransitionsFor('paused', 'staff'), ['published', 'draft', 'closed']);
  assert.deepEqual(needTransitionsFor('closed', 'staff'), ['draft']);
  // Ett utkast kan inte pausas, och inget läge leder till sig självt.
  assert.equal(canTransitionNeed('draft', 'paused', 'staff'), false);
  assert.equal(canTransitionNeed('published', 'published', 'staff'), false);
});

test('behovets statusbyten: bolagets steg och knapptexter', () => {
  assert.deepEqual(needTransitionsFor('draft', 'company'), ['pending_review', 'closed']);
  assert.deepEqual(needTransitionsFor('pending_review', 'company'), ['draft', 'closed']);
  assert.deepEqual(needTransitionsFor('published', 'company'), ['paused', 'closed']);
  assert.deepEqual(needTransitionsFor('closed', 'company'), ['draft']);
  assert.equal(needTransitionLabel('draft', 'pending_review', 'company'), 'Skicka till Movexum för granskning');
  assert.equal(needTransitionLabel('pending_review', 'draft', 'company'), 'Dra tillbaka från granskning');
  assert.equal(needTransitionLabel('pending_review', 'draft', 'staff'), 'Skicka tillbaka till bolaget');
  assert.equal(needTransitionLabel('closed', 'draft', 'company'), 'Öppna igen som utkast');
  assert.equal(needTransitionLabel('paused', 'published', 'company'), 'Publicera igen');
  assert.equal(isPrimaryNeedTransition('draft', 'pending_review'), true);
  assert.equal(isPrimaryNeedTransition('pending_review', 'draft'), false);
});

test('needContentChanged: oförändrad sparning är ingen ändring; taggordning spelar ingen roll', () => {
  const v = validateTalentNeedInput({
    title: 'Exjobb: energimodell',
    kind: 'exjobb',
    description: 'Bygg en modell för energiförbrukning.',
    tags: ['python', 'ml'],
    location: 'Gävle',
    work_mode: 'hybrid',
    compensation: 'paid',
    supervisor: true
  });
  assert.ok(v.ok);
  if (!v.ok) return;
  assert.equal(needContentChanged({ ...v.value, tags: ['ml', 'python'] }, v.value), false);
  assert.equal(needContentChanged({ ...v.value, title: 'Annat' }, v.value), true);
  assert.equal(needContentChanged({ ...v.value, deadline: '2027-01-01' }, v.value), true);
  assert.equal(needContentChanged({ ...v.value, anonymous: true }, v.value), true);
});

test('gallring: samtycket gäller ett år', () => {
  const consent = new Date('2026-10-19T10:00:00Z');
  const exp = studentProfileExpiresAt(consent);
  assert.equal(exp.toISOString().slice(0, 10), '2027-10-19');
  assert.equal(isStudentProfileExpired(exp, new Date('2027-10-18T00:00:00Z')), false);
  assert.equal(isStudentProfileExpired(exp, new Date('2027-10-20T00:00:00Z')), true);
});

test('anonymizeStudent bär aldrig namn eller e-post; publicCompanyLabel döljer anonyma bolag', () => {
  const a = anonymizeStudent({
    id: 'p',
    level: 'master',
    university: 'HiG',
    program: 'Datavetenskap',
    graduation_year: 2027,
    tags: [],
    seeking: ['exjobb'],
    available_from: null,
    location: '',
    remote_ok: true,
    summary: 'Gillar frontend.'
  });
  assert.equal(a.headline, 'Datavetenskap · HiG');
  assert.ok(!('email' in a) && !('first_name' in a));
  assert.equal(publicCompanyLabel({ anonymous: true }, 'Fixkod AB', 'Movexum'), 'Startup i Movexums inkubator');
  assert.equal(publicCompanyLabel({ anonymous: false }, 'Fixkod AB'), 'Fixkod AB');
});

test('Co-op är en egen typ med etikett och förklaring; varje typ har båda', () => {
  assert.ok(TALENT_NEED_KINDS.includes('coop'));
  for (const k of TALENT_NEED_KINDS) {
    assert.ok(TALENT_NEED_KIND_LABELS[k]);
    assert.ok(TALENT_NEED_KIND_HINTS[k]);
  }
});

test('studentProfileChecklist: visar vad som är ifyllt och vad som krävs — aldrig värden', () => {
  const list = studentProfileChecklist({ first_name: 'Ada', email: 'a@b.se', university: ' ', tags: [], seeking: ['coop'], graduation_year: 2027 });
  const by = Object.fromEntries(list.map((i) => [i.key, i]));
  assert.equal(by.first_name!.done, true);
  assert.equal(by.university!.done, false);
  assert.equal(by.university!.required, true);
  assert.equal(by.tags!.done, false);
  assert.equal(by.seeking!.done, true);
  assert.equal(by.graduation_year!.done, true);
  assert.equal(by.summary!.done, false);
  assert.equal(by.summary!.required, false);
  assert.ok(!JSON.stringify(list).includes('Ada'));
});

test('mostUsedTags: vanligast först, en tagg räknas en gång per lista', () => {
  assert.deepEqual(mostUsedTags([['python', 'python', 'cad'], ['python'], ['cad'], ['ekonomi']], 2), ['cad', 'python']);
});

test('uppdragstorget: datum och period i klartext', () => {
  assert.equal(formatTalentDate('2026-12-20', '2026-12-09'), '20 dec');
  assert.equal(formatTalentDate('2027-01-10', '2026-12-09'), '10 jan 2027');
  assert.equal(formatTalentDate('skräp'), '');
  assert.equal(needPeriodShort({ starts_at: '2027-01-18', ends_at: '2027-06-04' }), 'jan–jun 2027');
  assert.equal(needPeriodShort({ starts_at: '2026-11-01', ends_at: '2027-02-28' }), 'nov 2026 – feb 2027');
  assert.equal(needPeriodShort({ starts_at: '2027-03-01 00:00:00.000Z', ends_at: '2027-03-19' }), 'mar 2027');
  assert.equal(needPeriodShort({ starts_at: '2027-08-16', ends_at: null }), 'från aug 2027');
  assert.equal(needPeriodShort({}), 'Enligt överenskommelse');
});

test('uppdragstorget: sista ansökningsdag räknar ned de sista två veckorna', () => {
  const far = needDeadlineInfo('2027-02-15', '2026-12-09');
  assert.deepEqual(far && [far.label, far.hint, far.urgent], ['Sök senast 15 feb 2027', null, false]);
  const near = needDeadlineInfo('2026-12-20', '2026-12-09');
  assert.deepEqual(near && [near.label, near.hint, near.urgent], ['Sök senast 20 dec', '11 dagar kvar', true]);
  assert.equal(needDeadlineInfo('2026-12-09', '2026-12-09')?.hint, 'sista dagen i dag');
  assert.equal(needDeadlineInfo('2026-12-10', '2026-12-09')?.hint, '1 dag kvar');
  assert.equal(needDeadlineInfo(null, '2026-12-09'), null);
  assert.equal(isNewTalentNeed('2026-12-05 10:00:00.000Z', '2026-12-09'), true);
  assert.equal(isNewTalentNeed('2026-11-20 10:00:00.000Z', '2026-12-09'), false);
  assert.equal(isNewTalentNeed(null, '2026-12-09'), false);
});

test('uppdragstorget: sök matchar varje ord, utan hänsyn till skiftläge och å/ä/ö', () => {
  const n = { title: 'Exjobb: energimodell', description: 'Bygg en modell.', company: 'Nordvind Energi', location: 'Gävle', tags: ['maskininlarning', 'python'] };
  const label = (s: string) => (s === 'maskininlarning' ? 'Maskininlärning' : s);
  assert.equal(matchesTalentSearch(n, '', label), true);
  assert.equal(matchesTalentSearch(n, 'GAVLE exjobb', label), true);
  assert.equal(matchesTalentSearch(n, 'maskininlärning', label), true);
  assert.equal(matchesTalentSearch(n, 'python stockholm', label), false);
  assert.deepEqual(countNeedsByKind([{ kind: 'exjobb' }, { kind: 'exjobb' }, { kind: 'coop' }]).exjobb, 2);
  assert.equal(parseTalentBoardDesign('lista'), 'lista');
  assert.equal(parseTalentBoardDesign('<script>'), 'kort');
});
