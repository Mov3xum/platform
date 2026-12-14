import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  REDACTION_AI_MAX_CHARS,
  buildRedactionLines,
  chunkRedactionLines,
  dedupeRedactionFindings,
  findPersonnummer,
  findQuoteInLine,
  maskFromSuggestion,
  mergeRedactionSuggestions,
  normalizeRedactionSuggestions,
  parseRedactionAiLines,
  personnummerFindings,
  redactionAiDisabledByEnv,
  redactionRectForRange,
  scrubPersonnummer,
  summarizeRedactionSuggestions,
  validateRedactionAiFindings,
  type RedactionSuggestion
} from './redaction-suggestions.ts';
import { normalizeRedactionMasks } from './tender-redaction.ts';

test('textstycken blir rader i läsordning, med blanksteg där det finns ett glapp', () => {
  const lines = buildRedactionLines(
    [
      { str: '1 450 kr', x: 0.5, y: 0.2, w: 0.16, h: 0.02 },
      { str: 'Timpris:', x: 0.1, y: 0.201, w: 0.16, h: 0.02 },
      { str: 'Nästa rad', x: 0.1, y: 0.25, w: 0.18, h: 0.02 },
      { str: '   ', x: 0.1, y: 0.3, w: 0.05, h: 0.02 },
      { str: 'roterad', x: 0.1, y: 0.4, w: 0, h: 0.02 }
    ],
    3,
    10
  );
  assert.equal(lines.length, 2);
  assert.deepEqual(lines.map((l) => [l.id, l.page, l.text]), [
    [10, 3, 'Timpris: 1 450 kr'],
    [11, 3, 'Nästa rad']
  ]);
  assert.equal(lines[0].segs.length, 2);
  assert.equal(lines[0].text.slice(lines[0].segs[1].start, lines[0].segs[1].end), '1 450 kr');
});

test('stycken som ligger kant i kant slås ihop utan blanksteg', () => {
  const [line] = buildRedactionLines(
    [
      { str: 'Kon', x: 0.1, y: 0.2, w: 0.06, h: 0.02 },
      { str: 'sult', x: 0.16, y: 0.2, w: 0.08, h: 0.02 }
    ],
    1,
    0
  );
  assert.equal(line.text, 'Konsult');
});

test('rutan för ett teckenintervall täcker citatet med marginal och håller sig på raden', () => {
  const [line] = buildRedactionLines(
    [
      { str: 'Timpris:', x: 0.1, y: 0.2, w: 0.16, h: 0.02 },
      { str: '1 450 kr', x: 0.5, y: 0.2, w: 0.16, h: 0.02 }
    ],
    1,
    0
  );
  const [range] = findQuoteInLine(line.text, '1 450 kr');
  const rect = redactionRectForRange(line, range.start, range.end)!;
  // Hela andra stycket (0,50–0,66) ska ligga inuti rutan; första stycket inte.
  assert.ok(rect.x <= 0.5 && rect.x + rect.w >= 0.66);
  assert.ok(rect.x > 0.26);
  assert.ok(rect.y <= 0.2 && rect.y + rect.h >= 0.22);
  // Ett intervall över båda styckena ger en ruta över hela raden.
  const whole = redactionRectForRange(line, 0, line.text.length)!;
  assert.ok(whole.x <= 0.1 && whole.x + whole.w >= 0.66);
  assert.equal(redactionRectForRange(line, 8, 8), null);
});

test('citat hittas oavsett skiftläge och blanksteg — och bara om det står på raden', () => {
  assert.deepEqual(findQuoteInLine('Pris: 1 450  kr per timme, 1 450 kr', '1 450 KR'), [
    { start: 6, end: 15 },
    { start: 27, end: 35 }
  ]);
  assert.deepEqual(findQuoteInLine('Pris: 1 450 kr', '9 999 kr'), []);
  assert.deepEqual(findQuoteInLine('Pris', 'a'), []);
});

test('personnummer hittas av plattformen och skrivs över innan något skickas', () => {
  const text = 'Anna, 19850101-1236, tel 0701234567, org 556677-8899, belopp 1450000';
  const found = findPersonnummer(text);
  assert.deepEqual(
    found.map((r) => text.slice(r.start, r.end)),
    ['19850101-1236', '0701234567']
  );
  // Kontrollsiffran skiljer ett riktigt personnummer från ett telefonnummer.
  assert.equal(found[0].checksum, true);
  assert.equal(found[1].checksum, false);
  const scrubbed = scrubPersonnummer(text);
  assert.equal(scrubbed.length, text.length);
  assert.ok(scrubbed.includes('XXXXXXXX-XXXX'));
  assert.ok(!scrubbed.includes('19850101'));
  assert.ok(scrubbed.includes('556677-8899'));
  const findings = personnummerFindings([{ id: 4, page: 2, text }]);
  assert.equal(findings.length, 2);
  assert.equal(findings[0].reason, 'Personnummer');
  assert.equal(findings[0].source, 'pattern');
  assert.equal(findings[0].basis, 'osl_21_7');
  assert.match(findings[1].reason, /liknar/);
});

test('rader från webbläsaren tas emot strikt', () => {
  const ok = parseRedactionAiLines(
    [
      { id: 1, page: 1, text: 'Rad ett' },
      { id: 2, page: 2, text: '   ' },
      { id: 3, page: 2, text: 'Rad\u0000tre' }
    ],
    2
  )!;
  assert.deepEqual(ok.map((l) => l.id), [1, 3]);
  assert.equal(ok[1].text, 'Rad tre');
  assert.equal(parseRedactionAiLines([], 2), null);
  assert.equal(parseRedactionAiLines([{ id: 1, page: 3, text: 'x' }], 2), null);
  assert.equal(parseRedactionAiLines([{ id: 1, page: 1, text: 'x' }, { id: 1, page: 1, text: 'y' }], 2), null);
  assert.equal(parseRedactionAiLines([{ id: 1, page: 1, text: 'x'.repeat(501) }], 2), null);
  const big = Array.from({ length: 30 }, (_, i) => ({ id: i, page: 1, text: 'x'.repeat(500) }));
  assert.equal(parseRedactionAiLines(big, 2), null);
  assert.equal(parseRedactionAiLines('nej', 2), null);
});

test('modellens svar: bara citat som står ordagrant på en skickad rad blir förslag', () => {
  const lines = [
    { id: 7, page: 1, text: 'Timpris seniorkonsult: 1 450 kr' },
    { id: 8, page: 1, text: 'Kontakt: Anna Andersson, anna@exempel.se' }
  ];
  const { findings, rejected } = validateRedactionAiFindings(
    {
      suggestions: [
        { line: 7, quote: '1 450 kr', category: 'pris', reason: 'Timpris' },
        { line: 8, quote: 'Anna Andersson', category: 'personuppgift', basis: 'osl_31_16', reason: 'Namn' },
        { line: 8, quote: 'Bertil Påhittad', category: 'personuppgift' }, // står inte på raden
        { line: 99, quote: 'x y', category: 'pris' }, // raden skickades aldrig
        { line: 7, quote: '', category: 'okänd', reason: 'Hela raden\nmed radbrytning' },
        { line: 7, quote: '1 450 kr', category: 'pris' }, // dubblett
        'skräp'
      ]
    },
    lines
  );
  assert.equal(rejected, 3);
  assert.equal(findings.length, 3);
  assert.deepEqual(
    findings.map((f) => [f.line, lines.find((l) => l.id === f.line)!.text.slice(f.start, f.end), f.category, f.basis]),
    [
      [7, '1 450 kr', 'pris', 'osl_31_16'],
      [8, 'Anna Andersson', 'personuppgift', 'osl_31_16'],
      [7, 'Timpris seniorkonsult: 1 450 kr', 'annat', 'other']
    ]
  );
  assert.equal(findings[2].reason, 'Hela raden med radbrytning');
  assert.deepEqual(validateRedactionAiFindings(null, lines), { findings: [], rejected: 0 });
  assert.deepEqual(validateRedactionAiFindings({ suggestions: 'x' }, lines), { findings: [], rejected: 0 });
});

test('ett AI-förslag inuti ett personnummer tas bort — plattformens regel gäller', () => {
  const lines = [{ id: 1, page: 1, text: 'Pnr 19850101-1236 och annat' }];
  const pattern = personnummerFindings(lines);
  const ai = validateRedactionAiFindings({ suggestions: [{ line: 1, quote: 'XXXXXXXX-XXXX', category: 'personuppgift' }] }, [
    { id: 1, page: 1, text: scrubPersonnummer(lines[0].text) }
  ]).findings;
  assert.equal(ai.length, 1);
  const merged = dedupeRedactionFindings([...pattern, ...ai]);
  assert.equal(merged.length, 1);
  assert.equal(merged[0].source, 'pattern');
});

test('sparade förslag normaliseras och nya slås ihop utan att komma tillbaka', () => {
  const { suggestions, dropped } = normalizeRedactionSuggestions(
    [
      { id: 'a', page: 1, x: 0.1, y: 0.1, w: 0.2, h: 0.03, category: 'pris', reason: 'Timpris 19850101-1236', status: 'pending' },
      { id: 'a', page: 2, x: 0.1, y: 0.1, w: 0.2, h: 0.03, category: 'hittepå', status: 'dismissed', source: 'pattern' },
      { page: 9, x: 0, y: 0, w: 1, h: 1 },
      null
    ],
    2
  );
  assert.equal(dropped, 2);
  assert.equal(suggestions.length, 2);
  assert.equal(suggestions[0].basis, 'osl_31_16');
  assert.ok(!suggestions[0].reason.includes('19850101'));
  assert.equal(suggestions[1].category, 'annat');
  assert.equal(suggestions[1].status, 'dismissed');
  assert.equal(suggestions[1].source, 'pattern');
  assert.notEqual(suggestions[0].id, suggestions[1].id);

  const fresh = (id: string, page: number, x: number): RedactionSuggestion => ({
    id,
    page,
    x,
    y: 0.1,
    w: 0.2,
    h: 0.03,
    basis: 'osl_31_16',
    category: 'pris',
    reason: '',
    status: 'pending',
    source: 'ai'
  });
  const masks = normalizeRedactionMasks([{ page: 1, x: 0.5, y: 0.09, w: 0.3, h: 0.05 }], 2).masks;
  const merged = mergeRedactionSuggestions(
    suggestions,
    [fresh('n1', 1, 0.1), fresh('n2', 2, 0.1), fresh('n3', 1, 0.55), fresh('n4', 2, 0.6)],
    masks
  );
  // n1 = redan föreslagen, n2 = redan avvisad, n3 = redan maskad, n4 = ny.
  assert.equal(merged.added, 1);
  assert.equal(merged.skipped, 3);
  assert.deepEqual(merged.suggestions.map((s) => s.id).sort(), [suggestions[0].id, suggestions[1].id, 'n4'].sort());

  const summary = summarizeRedactionSuggestions(merged.suggestions);
  assert.equal(summary.pending, 2);
  assert.equal(summary.dismissed, 1);
  assert.deepEqual(summary.byCategory, [{ category: 'pris', label: 'Pris och kalkyl', pending: 2 }]);
});

test('ett godkänt förslag blir en vanlig maskning som bär sitt ursprung', () => {
  const mask = maskFromSuggestion(
    { id: 's', page: 2, x: 0.1, y: 0.2, w: 0.3, h: 0.04, basis: 'osl_21_7', category: 'personuppgift', reason: 'Namn', status: 'pending', source: 'ai' },
    'm1'
  );
  assert.deepEqual(mask, { id: 'm1', page: 2, x: 0.1, y: 0.2, w: 0.3, h: 0.04, basis: 'osl_21_7', origin: 'ai' });
  // Ursprunget överlever sparningen; ett okänt värde släpps.
  const saved = normalizeRedactionMasks([mask, { ...mask, id: 'm2', origin: 'annat' }], 3).masks;
  assert.equal(saved[0].origin, 'ai');
  assert.equal('origin' in saved[1], false);
});

test('rader delas i omgångar som ryms i ett anrop', () => {
  const lines = Array.from({ length: 100 }, (_, i) => ({ id: i, text: 'x'.repeat(400) }));
  const chunks = chunkRedactionLines(lines);
  assert.ok(chunks.length > 1);
  assert.equal(chunks.flat().length, 100);
  for (const c of chunks) assert.ok(c.reduce((n, l) => n + l.text.length + 8, 0) <= REDACTION_AI_MAX_CHARS);
  assert.deepEqual(chunkRedactionLines([]), []);
});

test('miljövariabeln som stänger av AI-förslagen', () => {
  for (const v of ['0', 'off', 'FALSE', ' Off ']) assert.equal(redactionAiDisabledByEnv(v), true);
  for (const v of [undefined, null, '', '1', 'on']) assert.equal(redactionAiDisabledByEnv(v), false);
});

test('indirekta uppgifter: flaggan följer med från modellens svar till det sparade förslaget', () => {
  const lines = [
    { id: 0, page: 1, text: 'Uppdrag åt en av landets tre största lastbilstillverkare, 2023.' },
    { id: 1, page: 1, text: 'Timpris: 1 450 kr' }
  ];
  const { findings, rejected } = validateRedactionAiFindings(
    {
      suggestions: [
        {
          line: 0,
          quote: 'en av landets tre största lastbilstillverkare',
          category: 'referens',
          basis: 'osl_31_16',
          reason: 'Enligt instruktion: kunden går att känna igen på bransch och storlek',
          indirect: true
        },
        { line: 1, quote: '1 450 kr', category: 'pris', basis: 'osl_31_16', reason: 'Timpris', indirect: 'ja' },
        // En indirekt uppgift måste också stå ordagrant på raden.
        { line: 0, quote: 'Scania', category: 'referens', basis: 'osl_31_16', reason: 'Kundens namn', indirect: true }
      ]
    },
    lines
  );
  assert.equal(rejected, 1);
  assert.equal(findings.length, 2);
  assert.equal(findings[0].indirect, true);
  assert.ok(findings[0].reason.startsWith('Enligt instruktion:'));
  assert.equal('indirect' in findings[1], false, 'bara true räknas');

  const { suggestions } = normalizeRedactionSuggestions(
    [
      { id: 'a', page: 1, x: 0.1, y: 0.1, w: 0.3, h: 0.02, category: 'referens', basis: 'osl_31_16', reason: 'Kund', source: 'ai', indirect: true },
      { id: 'b', page: 1, x: 0.1, y: 0.2, w: 0.3, h: 0.02, category: 'pris', basis: 'osl_31_16', reason: 'Pris', source: 'ai', indirect: 1 },
      { id: 'c', page: 1, x: 0.1, y: 0.3, w: 0.3, h: 0.02, category: 'personuppgift', basis: 'osl_21_7', reason: 'Personnummer', source: 'pattern', indirect: true }
    ],
    3
  );
  assert.equal(suggestions.find((s) => s.id === 'a')?.indirect, true);
  assert.equal(suggestions.find((s) => s.id === 'b')?.indirect, undefined);
  assert.equal(suggestions.find((s) => s.id === 'c')?.indirect, undefined, 'mönsterregeln är aldrig indirekt');
});
