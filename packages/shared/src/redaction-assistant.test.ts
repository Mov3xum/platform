import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  ASSISTANT_MAX_DOC_CHARS,
  ASSISTANT_MAX_MESSAGES,
  REDACTION_CLAIM_MAX_CHARS,
  REDACTION_INSTRUCTIONS_MAX_CHARS,
  REDACTION_INSTRUCTION_EXAMPLES,
  REDACTION_MAX_CLAIMS,
  cleanAssistantSelection,
  cleanClaimText,
  cleanRedactionInstructions,
  isClaimFilename,
  normalizeRedactionClaims,
  parseAssistantMessages,
  parseAssistantPages,
  redactionClaimView,
  redactionClaimsText,
  searchAssistantPages,
  withInstructionExample
} from './redaction-assistant.ts';

test('cleanClaimText skriver över personnummer, städar och kapar', () => {
  const res = cleanClaimText('Vi begär sekretess för\u0000 konsulten 19850101-0000.\r\n\r\n\r\n\r\nPrislistan i bilaga 3.   \n');
  assert.equal(res.truncated, false);
  assert.doesNotMatch(res.text, /19850101/);
  assert.match(res.text, /XXXXXXXX-XXXX/);
  assert.match(res.text, /konsulten/);
  assert.doesNotMatch(res.text, /\n{3,}/);
  const long = cleanClaimText('a'.repeat(REDACTION_CLAIM_MAX_CHARS + 50));
  assert.equal(long.truncated, true);
  assert.equal(long.text.length, REDACTION_CLAIM_MAX_CHARS);
});

test('normalizeRedactionClaims släpper skräp, dubbletter och det som går över taket', () => {
  const ok = { id: 'abc123def456', name: 'Begäran.pdf', text: 'Vi begär sekretess för à-priserna.', added_at: '2026-12-14T10:00:00Z', added_by: 'u1' };
  const many = Array.from({ length: REDACTION_MAX_CLAIMS + 2 }, (_, i) => ({ ...ok, id: `abc123def45${i}` }));
  assert.equal(normalizeRedactionClaims(many).length, REDACTION_MAX_CLAIMS);
  const res = normalizeRedactionClaims([ok, ok, { id: '../x', text: 'y' }, { id: 'tomtext12345', text: '   ' }, null, 'x']);
  assert.equal(res.length, 1);
  assert.equal(res[0].chars, ok.text.length);
  assert.deepEqual(normalizeRedactionClaims('nej'), []);
});

test('redactionClaimView lämnar aldrig hela texten', () => {
  const [c] = normalizeRedactionClaims([{ id: 'abc123def456', name: 'Begäran.pdf', text: 'x'.repeat(5000) }]);
  const view = redactionClaimView(c);
  assert.ok(view.preview.length <= 320);
  assert.ok(!('text' in view));
});

test('redactionClaimsText kapar och märker det', () => {
  const claims = normalizeRedactionClaims([
    { id: 'abc123def456', name: 'A', text: 'a'.repeat(100) },
    { id: 'abc123def457', name: 'B', text: 'b'.repeat(100) }
  ]);
  const text = redactionClaimsText(claims, 150);
  assert.match(text, /^\[A\]\na{100}\n\n\[B\]\nb{50}\n\[… kapat\]$/);
  assert.equal(redactionClaimsText([], 100), '');
  assert.equal(redactionClaimsText(claims, 0), '');
});

test('isClaimFilename', () => {
  assert.equal(isClaimFilename('Begäran.PDF'), true);
  assert.equal(isClaimFilename('brev.docx'), true);
  assert.equal(isClaimFilename('bild.png'), false);
  assert.equal(isClaimFilename('ingenandelse'), false);
});

test('parseAssistantMessages: sista måste vara användarens, personnummer skrivs över', () => {
  assert.equal(parseAssistantMessages([]), null);
  assert.equal(parseAssistantMessages([{ role: 'system', content: 'x' }]), null);
  assert.equal(parseAssistantMessages([{ role: 'user', content: 'hej' }, { role: 'assistant', content: 'svar' }]), null);
  const res = parseAssistantMessages([{ role: 'user', content: '  Får 850101-0000 maskas?  ' }]);
  assert.deepEqual(res, [{ role: 'user', content: 'Får XXXXXX-XXXX maskas?' }]);
  const long = Array.from({ length: ASSISTANT_MAX_MESSAGES + 7 }, (_, i) => ({ role: i % 2 === 0 ? 'user' : 'assistant', content: `m${i}` }));
  const kept = parseAssistantMessages(long)!;
  assert.equal(kept.length, ASSISTANT_MAX_MESSAGES);
  assert.equal(kept[kept.length - 1].role, 'user');
});

test('parseAssistantPages: bara sidor i handlingen, sorterade, med tak', () => {
  assert.deepEqual(parseAssistantPages(undefined, 5), []);
  assert.equal(parseAssistantPages('x', 5), null);
  const res = parseAssistantPages(
    [
      { page: 3, text: 'Tre 19850101-0000' },
      { page: 1, text: 'Ett' },
      { page: 1, text: 'Dubblett' },
      { page: 9, text: 'Utanför' },
      { page: 2, text: '   ' }
    ],
    5
  )!;
  assert.deepEqual(res.map((p) => p.page), [1, 3]);
  assert.doesNotMatch(res[1].text, /19850101/);
  const tooMuch = Array.from({ length: 60 }, (_, i) => ({ page: i + 1, text: 'x'.repeat(14_000) }));
  assert.ok(60 * 14_000 > ASSISTANT_MAX_DOC_CHARS);
  assert.equal(parseAssistantPages(tooMuch, 60), null);
});

test('cleanAssistantSelection och searchAssistantPages', () => {
  assert.equal(cleanAssistantSelection('  Timpris\n 1 450 kr  '), 'Timpris 1 450 kr');
  assert.equal(cleanAssistantSelection(12), '');
  const pages = [
    { page: 1, text: 'Anbudsgivaren lämnar timpris 1 450 kr per konsult.' },
    { page: 2, text: 'Referensuppdrag hos Exempelkommunen.' }
  ];
  assert.deepEqual(searchAssistantPages(pages, 'timpris konsult').map((h) => h.page), [1]);
  assert.deepEqual(searchAssistantPages(pages, 'finns inte'), []);
  assert.deepEqual(searchAssistantPages(pages, ' '), []);
});

test('instruktioner till AI:n: personnummer skrivs över, radbrytningar består, texten kapas', () => {
  const res = cleanRedactionInstructions('Föreslå alla timpriser.\r\n\r\n\r\n\r\nMaska allt om 19850101-1236.\u0000  \n');
  assert.equal(res.truncated, false);
  assert.ok(!res.text.includes('19850101'));
  assert.ok(!res.text.includes('\u0000'));
  assert.equal(res.text.split('\n').length, 3, 'tomma rader slås ihop till en');
  const long = cleanRedactionInstructions('a'.repeat(REDACTION_INSTRUCTIONS_MAX_CHARS + 500));
  assert.equal(long.truncated, true);
  assert.equal(long.text.length, REDACTION_INSTRUCTIONS_MAX_CHARS);
  assert.deepEqual(cleanRedactionInstructions(42), { text: '', truncated: false });
  assert.deepEqual(cleanRedactionInstructions('   \n  '), { text: '', truncated: false });
});

test('exempelraderna: ryms, är unika och läggs till en gång', () => {
  assert.ok(REDACTION_INSTRUCTION_EXAMPLES.length >= 4);
  const all = REDACTION_INSTRUCTION_EXAMPLES.map((e) => e.text).join('\n');
  assert.ok(all.length < REDACTION_INSTRUCTIONS_MAX_CHARS, 'alla exempel ska rymmas samtidigt');
  assert.equal(new Set(REDACTION_INSTRUCTION_EXAMPLES.map((e) => e.label)).size, REDACTION_INSTRUCTION_EXAMPLES.length);
  // Minst ett exempel gäller uppgifter som inte står rakt ut.
  assert.ok(REDACTION_INSTRUCTION_EXAMPLES.some((e) => /känna igen|räkna fram|indirekt/.test(e.text)));
  const first = REDACTION_INSTRUCTION_EXAMPLES[0].text;
  const once = withInstructionExample('', first);
  assert.equal(once, first);
  assert.equal(withInstructionExample(once, first), once);
  assert.equal(withInstructionExample('Egen rad.\n\n', first), `Egen rad.\n${first}`);
});
