import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  MEETING_GAP_MARKER,
  MEETING_TURN_PREFIX,
  MAX_MEETING_COUNTERPART,
  MAX_MEETING_SEGMENTS,
  isMeetingKind,
  meetingProtocolFilename,
  meetingSubjectLabel,
  normalizeMeetingCounterpart,
  normalizeMeetingKind,
  assembleMeetingTranscript,
  formatMeetingClock,
  isResumableMeetingStatus,
  isStaleMeeting,
  meetingTranscriptChars,
  normalizeMeetingSegments
} from './meeting';

test('normalizeMeetingSegments sorterar på index och dedupe:ar (sista vinner)', () => {
  const segments = normalizeMeetingSegments([
    { index: 2, text: 'tredje' },
    { index: 0, text: 'första (gammal)' },
    { index: 1, text: 'andra' },
    { index: 0, text: 'första (retry)' }
  ]);
  assert.deepEqual(
    segments.map((s) => s.text),
    ['första (retry)', 'andra', 'tredje']
  );
});

test('normalizeMeetingSegments filtrerar skräp och ogiltiga index', () => {
  const segments = normalizeMeetingSegments([
    null,
    'sträng',
    { index: -1, text: 'negativ' },
    { index: 1.5, text: 'decimal' },
    { index: MAX_MEETING_SEGMENTS + 1, text: 'över taket' },
    { index: 0, text: 'giltig' },
    { index: 3 } // saknad text → tom sträng (tystnad)
  ]);
  assert.equal(segments.length, 2);
  assert.equal(segments[0].text, 'giltig');
  assert.equal(segments[1].text, '');
});

test('assembleMeetingTranscript fogar ihop text och normaliserar whitespace', () => {
  const text = assembleMeetingTranscript([
    { index: 0, text: '  Vi pratade om   nästa steg. ' },
    { index: 1, text: 'Beslut: ansöka till Vinnova.' }
  ]);
  assert.equal(text, 'Vi pratade om nästa steg. Beslut: ansöka till Vinnova.');
});

test('assembleMeetingTranscript markerar saknade segment som EN lucka per svit', () => {
  const text = assembleMeetingTranscript([
    { index: 0, text: 'Inledning.' },
    // index 1 + 2 saknas (uppladdning föll)
    { index: 3, text: 'Avslutning.' }
  ]);
  assert.equal(text, `Inledning.\n\n${MEETING_GAP_MARKER}\n\nAvslutning.`);
  assert.equal(text.split(MEETING_GAP_MARKER).length - 1, 1);
});

test('assembleMeetingTranscript hoppar tysta segment utan lucka-markör', () => {
  const text = assembleMeetingTranscript([
    { index: 0, text: 'Före tystnaden.' },
    { index: 1, text: '' }, // tystnad — inget fel
    { index: 2, text: 'Efter tystnaden.' }
  ]);
  assert.equal(text, 'Före tystnaden. Efter tystnaden.');
  assert.ok(!text.includes(MEETING_GAP_MARKER));
});

test('assembleMeetingTranscript prefixar talar-etikett när den finns', () => {
  const text = assembleMeetingTranscript([
    { index: 0, text: 'Hur går försäljningen?', speaker: 'Talare 1' },
    { index: 1, text: 'Bra — två nya kunder.', speaker: 'Talare 2' }
  ]);
  assert.equal(text, 'Talare 1: Hur går försäljningen? Talare 2: Bra — två nya kunder.');
});

test('normalizeMeetingSegments läser talarturer och språk, filtrerar tomma turer', () => {
  const [seg] = normalizeMeetingSegments([
    {
      index: 0,
      text: 'Hur går det? Bra.',
      language: 'SV',
      turns: [
        { speaker: 'S1', text: ' Hur går det? ' },
        { speaker: 'S2', text: '   ' },
        { speaker: 'S2', text: 'Bra.' },
        'skräp',
        { text: 'utan talare' }
      ]
    }
  ]);
  assert.equal(seg.language, 'sv');
  assert.deepEqual(seg.turns, [
    { speaker: 'S1', text: 'Hur går det?' },
    { speaker: 'S2', text: 'Bra.' },
    { speaker: '?', text: 'utan talare' }
  ]);
  const [plain] = normalizeMeetingSegments([{ index: 0, text: 'x', turns: [], language: 'not a code' }]);
  assert.equal(plain.turns, undefined);
  assert.equal(plain.language, undefined);
});

test('assembleMeetingTranscript renderar diariserade turer som repliker med talstreck', () => {
  const text = assembleMeetingTranscript([
    { index: 0, text: 'Inledning utan turer.' },
    {
      index: 1,
      text: 'Hur går försäljningen? Bra — två nya kunder.',
      turns: [
        { speaker: 'S1', text: 'Hur går försäljningen?' },
        { speaker: 'S2', text: 'Bra — två nya kunder.' }
      ]
    },
    { index: 2, text: 'Avslutning.' }
  ]);
  assert.equal(
    text,
    [
      'Inledning utan turer.',
      `${MEETING_TURN_PREFIX}Hur går försäljningen?`,
      `${MEETING_TURN_PREFIX}Bra — två nya kunder.`,
      'Avslutning.'
    ].join('\n\n')
  );
});

test('assembleMeetingTranscript: en enda tur är vanlig text (inga talstreck, inga etiketter)', () => {
  const text = assembleMeetingTranscript([
    { index: 0, text: 'Bara en person pratar.', turns: [{ speaker: 'S1', text: 'Bara en person pratar.' }] },
    { index: 1, text: 'Fortsätter.' }
  ]);
  assert.equal(text, 'Bara en person pratar. Fortsätter.');
  assert.ok(!text.includes('S1'));
});

test('mötestyp: okänt/saknat ⇒ startup, motpart trimmas och cappas', () => {
  assert.equal(normalizeMeetingKind(undefined), 'startup');
  assert.equal(normalizeMeetingKind('skräp'), 'startup');
  assert.equal(normalizeMeetingKind('internal'), 'internal');
  assert.equal(normalizeMeetingKind('external'), 'external');
  assert.equal(isMeetingKind('startup'), true);
  assert.equal(isMeetingKind(''), false);
  assert.equal(normalizeMeetingCounterpart('  Region   Gävleborg '), 'Region Gävleborg');
  assert.equal(normalizeMeetingCounterpart(null), '');
  assert.equal(normalizeMeetingCounterpart('x'.repeat(500)).length, MAX_MEETING_COUNTERPART);
});

test('meetingSubjectLabel: bolagsnamn för bolagsmöte, motpart/typ annars', () => {
  assert.equal(meetingSubjectLabel({ kind: 'startup', startupName: 'Fixkod AB' }), 'Fixkod AB');
  assert.equal(meetingSubjectLabel({ kind: 'startup' }), 'Bolag ej valt');
  assert.equal(meetingSubjectLabel({ kind: 'internal', counterpart: 'Ledningsgrupp' }), 'Ledningsgrupp');
  assert.equal(meetingSubjectLabel({ kind: 'external' }), 'Externt möte');
  // Motparten ignoreras för bolagsmöten — bolaget är alltid ämnet.
  assert.equal(
    meetingSubjectLabel({ kind: 'startup', startupName: 'Fixkod AB', counterpart: 'Almi' }),
    'Fixkod AB'
  );
});

test('meetingProtocolFilename är filsystemsäkert, daterat och cappat', () => {
  const name = meetingProtocolFilename({
    kind: 'external',
    counterpart: 'Region Gävleborg / Näringsliv: "Q3"',
    title: 'Uppföljning',
    dateIso: '2026-09-13T10:00:00.000Z'
  });
  assert.ok(name.endsWith('.md'));
  assert.ok(name.startsWith('Mötesanteckning – Region Gävleborg'));
  assert.ok(!/[\\/:*?"<>|]/.test(name));
  assert.ok(name.includes('2026-09-13'));
  assert.ok(name.includes('Uppföljning'));
  const long = meetingProtocolFilename({ kind: 'internal', counterpart: 'x'.repeat(300), dateIso: 'nej' });
  assert.ok(long.length <= 124);
  assert.ok(long.includes('datum'));
  assert.equal(meetingProtocolFilename({ kind: 'internal', dateIso: '2026-01-02' }), 'Mötesanteckning – Internt möte – 2026-01-02.md');
});

test('assembleMeetingTranscript på tom input ger tom sträng', () => {
  assert.equal(assembleMeetingTranscript([]), '');
  assert.equal(assembleMeetingTranscript(undefined), '');
  assert.equal(assembleMeetingTranscript('skräp'), '');
});

test('meetingTranscriptChars summerar segmentens textlängd', () => {
  assert.equal(
    meetingTranscriptChars([
      { index: 0, text: 'abc' },
      { index: 1, text: 'de' }
    ]),
    5
  );
});

test('formatMeetingClock formaterar m:ss och h:mm:ss', () => {
  assert.equal(formatMeetingClock(0), '0:00');
  assert.equal(formatMeetingClock(65), '1:05');
  assert.equal(formatMeetingClock(3600), '1:00:00');
  assert.equal(formatMeetingClock(3725), '1:02:05');
  assert.equal(formatMeetingClock(-5), '0:00');
  assert.equal(formatMeetingClock(Number.NaN), '0:00');
});

test('isResumableMeetingStatus: recording/ended ja, saved/discarded nej', () => {
  assert.equal(isResumableMeetingStatus('recording'), true);
  assert.equal(isResumableMeetingStatus('ended'), true);
  assert.equal(isResumableMeetingStatus('saved'), false);
  assert.equal(isResumableMeetingStatus('discarded'), false);
  assert.equal(isResumableMeetingStatus(''), false);
});

test('isStaleMeeting: äldre än purge-fönstret ⇒ true, färsk/ogiltig ⇒ false', () => {
  const now = new Date('2026-09-02T12:00:00Z');
  assert.equal(isStaleMeeting('2026-08-20T12:00:00Z', now), true);
  assert.equal(isStaleMeeting('2026-09-01T12:00:00Z', now), false);
  assert.equal(isStaleMeeting(undefined, now), false);
  assert.equal(isStaleMeeting('inte-ett-datum', now), false);
});

// ─── Tidsstämplar, tolkning, deltagare, Mina möten (2026-11) ───────────────

import {
  formatMeetingDuration,
  meetingActionDueDate,
  meetingProtocolActionItems,
  meetingProtocolCounts,
  meetingProtocolSummary,
  normalizeMeetingActionItem,
  MAX_MEETING_ACTION_CHARS,
  MAX_MEETING_ACTION_ITEMS,
  meetingSegmentsDuration,
  meetingTranscriptSpeakers,
  meetingWallDuration,
  normalizeMeetingParticipants,
  addMeetingParticipants,
  buildMeetingPeople,
  removeMeetingParticipant,
  suggestMeetingPeople,
  parseMeetingTranscript,
  renameMeetingSpeaker,
  splitMeetingNoteBody,
  anonymizeMeetingSpeakers,
  MEETING_NOTE_TRANSCRIPT_HEADING
} from './meeting';

test('tidsstämplar: varje segment blir ett eget stycke med tid sedan mötets start', () => {
  const out = assembleMeetingTranscript(
    [
      { index: 0, text: 'Välkomna allihop.', start: 0, duration: 18 },
      { index: 1, text: 'Vi börjar med budgeten.', start: 18, duration: 75 },
      { index: 3, text: 'Avslutningsvis.', start: 3700, duration: 40 }
    ],
    { timestamps: true }
  );
  assert.equal(
    out,
    `[0:00] Välkomna allihop.\n\n[0:18] Vi börjar med budgeten.\n\n${MEETING_GAP_MARKER}\n\n[1:01:40] Avslutningsvis.`
  );
});

test('tidsstämplar: utan start får segmentet ingen tid (gissas aldrig)', () => {
  const out = assembleMeetingTranscript([{ index: 0, text: 'Hej.' }], { timestamps: true });
  assert.equal(out, 'Hej.');
});

test('tidsstämplar: talarturer får segmentets start + turens egen start', () => {
  const out = assembleMeetingTranscript(
    [
      {
        index: 0,
        text: 'x',
        start: 60,
        turns: [
          { speaker: 'S1', text: 'Fråga?', start: 0 },
          { speaker: 'S2', text: 'Svar.', start: 12.4 }
        ]
      }
    ],
    { timestamps: true }
  );
  assert.equal(out, '[1:00] – Fråga?\n\n[1:12] – Svar.');
});

test('normalizeMeetingSegments behåller giltiga start/duration och släpper skräp', () => {
  const [a, b] = normalizeMeetingSegments([
    { index: 0, text: 'a', start: 12.34, duration: 60 },
    { index: 1, text: 'b', start: -5, duration: 'x' }
  ]);
  assert.equal(a.start, 12.3);
  assert.equal(a.duration, 60);
  assert.equal(b.start, undefined);
  assert.equal(b.duration, undefined);
});

test('längd: ur segmenten och ur väggklockan', () => {
  assert.equal(meetingSegmentsDuration([{ index: 0, text: '', start: 0, duration: 20 }, { index: 1, text: '', start: 20, duration: 80 }]), 100);
  assert.equal(meetingSegmentsDuration([{ index: 0, text: 'x' }]), null);
  assert.equal(meetingWallDuration('2026-11-01T10:00:00Z', '2026-11-01T10:45:00Z'), 2700);
  assert.equal(meetingWallDuration('2026-11-01T10:00:00Z', '2026-11-01T09:00:00Z'), null);
  assert.equal(formatMeetingDuration(2700), '45 min');
  assert.equal(formatMeetingDuration(3900), '1 h 05 min');
  assert.equal(formatMeetingDuration(20), 'under 1 min');
  assert.equal(formatMeetingDuration(null), '');
});

test('parseMeetingTranscript: tid, talare, talstreck, lucka och fortsättningsrader', () => {
  const text = [
    '[0:00] Talare 1: Välkomna.',
    'Det här fortsätter repliken.',
    '',
    '[0:18] Anna-Karin Ek: Tack!',
    '',
    MEETING_GAP_MARKER,
    '',
    '[1:02:03] – En replik från ljudet.',
    '',
    'vi pratade om: budgeten och annat'
  ].join('\n');
  const rows = parseMeetingTranscript(text);
  assert.equal(rows.length, 5);
  assert.deepEqual(rows[0], { kind: 'line', time: '0:00', seconds: 0, speaker: 'Talare 1', text: 'Välkomna. Det här fortsätter repliken.' });
  assert.equal(rows[1].speaker, 'Anna-Karin Ek');
  assert.equal(rows[1].seconds, 18);
  assert.equal(rows[2].kind, 'gap');
  assert.equal(rows[3].turn, true);
  assert.equal(rows[3].seconds, 3723);
  // Löptext med kolon tolkas inte som en talare.
  assert.equal(rows[4].speaker, undefined);
  assert.equal(rows[4].text, 'vi pratade om: budgeten och annat');
});

test('talare: lista och namnbyte bara först på raden', () => {
  const text = '[0:00] Talare 1: Hej Talare 2: inget byte här.\n\n[0:10] Talare 2: Hej.\n\nTalare 1: Igen.';
  assert.deepEqual(meetingTranscriptSpeakers(text), ['Talare 1', 'Talare 2']);
  const renamed = renameMeetingSpeaker(text, 'Talare 1', 'Anna');
  assert.equal(
    renamed,
    '[0:00] Anna: Hej Talare 2: inget byte här.\n\n[0:10] Talare 2: Hej.\n\nAnna: Igen.'
  );
  assert.equal(renameMeetingSpeaker(text, 'Talare 1', '  '), text);
  // Kolon i namnet tas bort (skulle annars bryta tolkningen).
  assert.ok(renameMeetingSpeaker(text, 'Talare 2', 'Erik: VD').includes('[0:10] Erik VD: Hej.'));
});

test('deltagare: namn ur text eller lista, utan e-post/sifferkedjor, dedupe', () => {
  assert.deepEqual(normalizeMeetingParticipants('Anna, Erik;  anna \n kalle@x.se, 19900101-1234, Lisa'), [
    'Anna',
    'Erik',
    'Lisa'
  ]);
  assert.deepEqual(normalizeMeetingParticipants(['Anna', 3, '']), ['Anna']);
  assert.equal(normalizeMeetingParticipants(Array.from({ length: 40 }, (_, i) => `P${String.fromCharCode(65 + (i % 26))}${i}`)).length, 20);
});

const PEOPLE_ROWS = [
  { id: 'u1', display_name: 'Åsa Berg', roles: ['coach'], linked_startups: ['s9'] },
  { id: 'u2', display_name: 'Erik Lund', roles: ['admin'] },
  { id: 'u3', display_name: 'Lisa Ek', roles: ['startup_member'], linked_startups: ['s1'] },
  { id: 'u4', display_name: 'Omar Ali', roles: ['startup_member'], linked_startups: ['s2'] },
  { id: 'u5', display_name: '', roles: ['coach'] },
  { id: 'u6', display_name: 'kalle@exempel.se', roles: ['coach'] },
  { id: 'u7', display_name: 'Vera Observatör', roles: ['observer'] },
  { id: 'u1', display_name: 'Dubblett', roles: ['coach'] },
  { display_name: 'Utan id', roles: ['coach'] }
];

test('användare som deltagare: bara namngivna, aldrig e-post, personal först', () => {
  const people = buildMeetingPeople(PEOPLE_ROWS);
  assert.deepEqual(
    people.map((p) => [p.id, p.name, p.group]),
    [
      ['u2', 'Erik Lund', 'staff'],
      ['u1', 'Åsa Berg', 'staff'],
      ['u3', 'Lisa Ek', 'startup'],
      ['u4', 'Omar Ali', 'startup'],
      ['u7', 'Vera Observatör', 'other']
    ]
  );
  // Personalens bolagskopplingar används inte; medlemmens gör det.
  assert.deepEqual(people.find((p) => p.id === 'u1')?.startupIds, []);
  assert.deepEqual(people.find((p) => p.id === 'u3')?.startupIds, ['s1']);
  assert.deepEqual(buildMeetingPeople([]), []);
});

test('förslag utan söktext: jag, mötets bolag, personalen — inte andra bolag', () => {
  const people = buildMeetingPeople(PEOPLE_ROWS);
  assert.deepEqual(
    suggestMeetingPeople(people, { meId: 'u1', startupId: 's1' }).map((p) => p.name),
    ['Åsa Berg', 'Lisa Ek', 'Erik Lund']
  );
  // Utan bolag: bara personalen.
  assert.deepEqual(
    suggestMeetingPeople(people).map((p) => p.name),
    ['Erik Lund', 'Åsa Berg']
  );
  // Redan valda föreslås inte igen (skiftlägesokänsligt).
  assert.deepEqual(
    suggestMeetingPeople(people, { selected: ['erik lund'] }).map((p) => p.name),
    ['Åsa Berg']
  );
});

test('förslag med söktext: alla kretsar, accenter spelar ingen roll, tak', () => {
  const people = buildMeetingPeople(PEOPLE_ROWS);
  assert.deepEqual(
    suggestMeetingPeople(people, { query: 'omar' }).map((p) => p.name),
    ['Omar Ali']
  );
  assert.deepEqual(
    suggestMeetingPeople(people, { query: 'asa' }).map((p) => p.name),
    ['Åsa Berg']
  );
  assert.deepEqual(
    suggestMeetingPeople(people, { query: 'berg åsa' }).map((p) => p.name),
    ['Åsa Berg']
  );
  assert.deepEqual(suggestMeetingPeople(people, { query: 'finns inte' }), []);
  // Namn som börjar med söktexten går före namn som bara innehåller den.
  const many = buildMeetingPeople([
    { id: 'a', display_name: 'Marianne Ek', roles: ['coach'] },
    { id: 'b', display_name: 'Anne Ek', roles: ['coach'] },
    { id: 'c', display_name: 'Anne Ek', roles: ['mentor'] }
  ]);
  assert.deepEqual(
    suggestMeetingPeople(many, { query: 'anne' }).map((p) => p.id),
    ['b', 'a']
  );
  assert.equal(suggestMeetingPeople(many, { query: 'ek', limit: 1 }).length, 1);
});

test('lägg till och ta bort deltagare: samma regler som normaliseringen', () => {
  const start = ['Anna'];
  assert.deepEqual(addMeetingParticipants(start, 'Erik, anna; Lisa'), ['Anna', 'Erik', 'Lisa']);
  // Inget nytt ⇒ samma lista (ingen onödig omritning).
  assert.equal(addMeetingParticipants(start, 'ANNA'), start);
  assert.equal(addMeetingParticipants(start, 'kalle@exempel.se'), start);
  assert.equal(addMeetingParticipants(start, '   '), start);
  const full = Array.from({ length: 20 }, (_, i) => `Person ${String.fromCharCode(65 + i)}`);
  assert.equal(addMeetingParticipants(full, 'En till'), full);
  assert.deepEqual(removeMeetingParticipant(['Anna', 'Erik'], 'anna'), ['Erik']);
});

test('protokollutdrag: sammanfattning och räkning av beslut/åtgärder', () => {
  const protocol =
    'Sammanfattning:\nVi gick igenom budgeten och pilotkunden.\nNästa steg diskuterades.\n\n' +
    'Beslut:\n- Budgeten fastställdes\n- Pilot startar i december\n\n' +
    'Åtgärdspunkter:\n- Coachen bokar möte\n';
  assert.equal(meetingProtocolSummary(protocol), 'Vi gick igenom budgeten och pilotkunden. Nästa steg diskuterades.');
  assert.deepEqual(meetingProtocolCounts(protocol), { decisions: 2, actions: 1 });
  assert.deepEqual(meetingProtocolCounts('Beslut:\n- Inga formella beslut.\n\nÅtgärdspunkter:\n- Inga åtgärdspunkter.'), {
    decisions: 0,
    actions: 0
  });
  assert.equal(meetingProtocolSummary('Fri text utan rubriker.\n\nMer.'), 'Fri text utan rubriker.');
  const long = meetingProtocolSummary(`Sammanfattning:\n${'ord '.repeat(200)}`, 50);
  assert.ok(long.length <= 51 && long.endsWith('…'));
});

test('splitMeetingNoteBody: äldre anteckning delas i protokoll och transkript', () => {
  const body = `Mötesanteckning (2026-11-01)\n\nSammanfattning:\nX\n\n${MEETING_NOTE_TRANSCRIPT_HEADING}\n\nHej hej.\n\nGenererat med stöd av AI (Voxtral/Mistral, EU) – verifierat av coach före sparande.`;
  const { main, transcript } = splitMeetingNoteBody(body);
  assert.equal(transcript, 'Hej hej.');
  assert.ok(main.startsWith('Mötesanteckning'));
  assert.ok(main.endsWith('före sparande.'));
  assert.ok(!main.includes('Hej hej'));
  assert.deepEqual(splitMeetingNoteBody('Vanlig anteckning'), { main: 'Vanlig anteckning', transcript: '' });
});

test('anonymizeMeetingSpeakers: namn blir Talare N, anonyma etiketter behålls', () => {
  const text = '[0:00] Anna: Hej.\n\n[0:10] Talare 1: Hej Anna.\n\n[0:20] Erik Ek: Tja.\n\nAnna: Igen.';
  assert.equal(
    anonymizeMeetingSpeakers(text),
    '[0:00] Talare 2: Hej.\n\n[0:10] Talare 1: Hej Anna.\n\n[0:20] Talare 3: Tja.\n\nTalare 2: Igen.'
  );
  assert.equal(anonymizeMeetingSpeakers('Bara text.'), 'Bara text.');
});

test('meetingProtocolActionItems: åtgärdspunkterna blir korttitlar, "Inga …" och dubbletter räknas inte', () => {
  const protocol =
    'Sammanfattning:\nVi gick igenom budgeten.\n\n' +
    'Beslut:\n- Budgeten fastställdes\n\n' +
    'Åtgärdspunkter:\n- Coachen bokar möte med banken (senast 15 december)\n' +
    '* Skicka avtalet till bolaget\n1. Uppdatera pitchen\n- [ ] Ring revisorn\n' +
    '- Skicka avtalet till bolaget\nLöptext utan punkt räknas inte\n';
  assert.deepEqual(meetingProtocolActionItems(protocol), [
    'Coachen bokar möte med banken (senast 15 december)',
    'Skicka avtalet till bolaget',
    'Uppdatera pitchen',
    'Ring revisorn'
  ]);
  assert.deepEqual(meetingProtocolActionItems('Åtgärdspunkter:\n- Inga åtgärdspunkter.'), []);
  assert.deepEqual(meetingProtocolActionItems('Fri text utan rubriker.'), []);
  // Beslut blir aldrig kort.
  assert.deepEqual(meetingProtocolActionItems('Beslut:\n- Vi kör\n'), []);
});

test('meetingProtocolActionItems: tak på antal och längd', () => {
  const many = 'Åtgärder:\n' + Array.from({ length: 30 }, (_, i) => `- Punkt ${i + 1}`).join('\n');
  assert.equal(meetingProtocolActionItems(many).length, MAX_MEETING_ACTION_ITEMS);
  const long = normalizeMeetingActionItem(`- ${'ord '.repeat(300)}`);
  assert.ok(long.length <= MAX_MEETING_ACTION_CHARS && long.endsWith('…'));
  assert.equal(normalizeMeetingActionItem('  -   Inga åtgärdspunkter. '), '');
  assert.equal(normalizeMeetingActionItem(null), '');
});

test('meetingActionDueDate: bara datum efter ett deadline-ord tolkas', () => {
  const today = '2026-12-03';
  assert.equal(meetingActionDueDate('Boka banken (senast 15 december)', today), '2026-12-15');
  assert.equal(meetingActionDueDate('Skicka avtalet, deadline: 2027-01-10.', today), '2027-01-10');
  assert.equal(meetingActionDueDate('Klart till den 3 mars', today), '2027-03-03');
  assert.equal(meetingActionDueDate('Senast den 15:e dec. 2026', today), '2026-12-15');
  assert.equal(meetingActionDueDate('Senast 3 december', today), '2026-12-03');
  assert.equal(meetingActionDueDate('Senast 2 december', today), '2027-12-02');
  // Ett datum i löptexten är ingen deadline.
  assert.equal(meetingActionDueDate('Följ upp mötet den 15 december med banken', today), null);
  assert.equal(meetingActionDueDate('Uppdatera pitchen', today), null);
  // Ogiltiga datum och okända månader gissas aldrig.
  assert.equal(meetingActionDueDate('Senast 31 februari', today), null);
  assert.equal(meetingActionDueDate('Senast 2026-13-40', today), null);
  assert.equal(meetingActionDueDate('Senast 5 veckor', today), null);
  assert.equal(meetingActionDueDate('Senast 15 december', 'inte-ett-datum'), null);
});

// ─── Långa möten: avsnitt som överlappar, statistik, felbesked (2026-12) ───

import {
  describeMeetingRequestFailure,
  meetingAcceptsSegments,
  mergeMeetingSegment,
  normalizeMeetingClientStats
} from './meeting';

test('mergeMeetingSegment: lägger till mot listan som den ser ut nu', () => {
  const stored = [
    { index: 0, text: 'Hej' },
    { index: 1, text: 'Ett' }
  ];
  // Avsnitt 3 blev klart före avsnitt 2 (det långsamma läste listan tidigare).
  const afterThree = mergeMeetingSegment(stored, { index: 3, text: 'Tre' });
  const afterTwo = mergeMeetingSegment(afterThree, { index: 2, text: 'Två' });
  assert.deepEqual(
    afterTwo.map((s) => [s.index, s.text]),
    [
      [0, 'Hej'],
      [1, 'Ett'],
      [2, 'Två'],
      [3, 'Tre']
    ]
  );
  // Ett nytt försök med samma index ersätter, det dubblerar inte.
  const retried = mergeMeetingSegment(afterTwo, { index: 2, text: 'Två igen' });
  assert.equal(retried.length, 4);
  assert.equal(retried[2].text, 'Två igen');
  // Skräp i databasen fäller inte sammanslagningen.
  assert.deepEqual(mergeMeetingSegment(null, { index: 0, text: 'Först' }), [{ index: 0, text: 'Först' }]);
});

test('meetingAcceptsSegments: under inspelning och efter avslut, aldrig sparat eller kastat', () => {
  assert.equal(meetingAcceptsSegments('recording'), true);
  assert.equal(meetingAcceptsSegments('ended'), true);
  assert.equal(meetingAcceptsSegments('saved'), false);
  assert.equal(meetingAcceptsSegments('discarded'), false);
  assert.equal(meetingAcceptsSegments(''), false);
});

test('normalizeMeetingClientStats: bara tal, och felbeskedet tvättas', () => {
  const stats = normalizeMeetingClientStats({
    recorded: 26,
    uploaded: '24',
    failed: 2,
    pending: -1,
    silent: 1.9,
    emptyWithAudio: 'x',
    seconds: 1900,
    skippedWait: true,
    lastError: 'Fel för anna@exempel.se med 199001011234\n  igen',
    transcript: 'ska inte följa med'
  });
  assert.deepEqual(stats, {
    recorded: 26,
    uploaded: 24,
    failed: 2,
    pending: 0,
    silent: 1,
    emptyWithAudio: 0,
    seconds: 1900,
    skippedWait: true,
    lastError: 'Fel för [e-post] med [nummer] igen'
  });
  assert.equal(normalizeMeetingClientStats(null), null);
  assert.equal(normalizeMeetingClientStats('x'), null);
  assert.equal(normalizeMeetingClientStats({ recorded: 9999 })?.recorded, 240);
  assert.ok((normalizeMeetingClientStats({ lastError: 'a'.repeat(500) })?.lastError ?? '').length <= 160);
});

test('describeMeetingRequestFailure: säger att mötet finns kvar', () => {
  for (const text of [
    describeMeetingRequestFailure('network'),
    describeMeetingRequestFailure('timeout'),
    describeMeetingRequestFailure('http', 401),
    describeMeetingRequestFailure('http', 502)
  ]) {
    assert.match(text, /finns kvar/);
  }
  assert.match(describeMeetingRequestFailure('http', 401), /inloggad/);
  assert.match(describeMeetingRequestFailure('http', 502), /502/);
});

// ── Långa möten: transkriptet ryms och kapas aldrig tyst ───────────────────
import {
  MAX_MEETING_SECONDS as MAX_SECONDS_FOR_CAP,
  MAX_MEETING_TRANSCRIPT_CHARS,
  LEGACY_MEETING_TRANSCRIPT_CHARS,
  capMeetingTranscript
} from './meeting';

test('ett möte på tre timmar i högt taltempo ryms under transkripttaket', () => {
  // 90 s per avsnitt, 170 ord/minut ≈ 255 ord ≈ 1 700 tecken per avsnitt.
  const perSegment = 'ord '.repeat(425).trim(); // 1 699 tecken
  const count = MAX_SECONDS_FOR_CAP / 90;
  const segments = Array.from({ length: count }, (_, i) => ({
    index: i,
    text: perSegment,
    start: i * 90,
    duration: 90
  }));
  const transcript = assembleMeetingTranscript(segments, { timestamps: true });
  assert.ok(transcript.length > LEGACY_MEETING_TRANSCRIPT_CHARS, 'större än det gamla taket');
  assert.ok(transcript.length < MAX_MEETING_TRANSCRIPT_CHARS, `ryms: ${transcript.length}`);
  assert.equal(capMeetingTranscript(transcript).cut, false);
});

test('capMeetingTranscript säger när något kapats och kapar vid en radbrytning', () => {
  const short = capMeetingTranscript('hej', 10);
  assert.deepEqual(short, { text: 'hej', cut: false, dropped: 0 });

  const lines = Array.from({ length: 30 }, (_, i) => `rad ${String(i).padStart(2, '0')} med text`).join('\n');
  const capped = capMeetingTranscript(lines, 200);
  assert.equal(capped.cut, true);
  assert.ok(capped.text.length <= 200);
  assert.ok(lines.startsWith(capped.text));
  assert.ok(capped.text.endsWith('text'), 'slutar på en hel rad');
  assert.equal(capped.dropped, lines.length - capped.text.length);

  // Utan radbrytning nära taket: hård kapning, fortfarande flaggad.
  const solid = capMeetingTranscript('x'.repeat(500), 100);
  assert.equal(solid.cut, true);
  assert.equal(solid.text.length, 100);
});
