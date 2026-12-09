import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  applyToolContextPersistBudget,
  buildToolContext,
  chatMessagesForClient,
  CHAT_TOOL_CONTEXT_MAX_CHARS,
  parseThreadSummary,
  planHistory,
  selectToolContexts,
  serializeThreadSummary,
  slimMessagesForSave,
  summaryTranscript,
  threadSummaryPrefix
} from './chat-memory';

test('buildToolContext: en rad per anrop, kapat resultat, inga dokumentargument', () => {
  const ctx = buildToolContext([
    { tool: 'query_collection', args: '{"collection":"startups"}', result: '{"ok":true,"items":[{"id":"a1","name":"Fixkod"}]}', ok: true },
    { tool: 'generate_document', args: '{"title":"' + 'x'.repeat(5000) + '"}', result: '{"ok":true}', ok: true },
    { tool: 'web_search', args: '{"query":"startups sverige"}', result: 'y'.repeat(4000), ok: true },
    { tool: 'count_collection', args: '{}', result: '{"ok":false}', ok: false }
  ]);
  const lines = ctx.split('\n');
  assert.equal(lines.length, 4);
  assert.ok(lines[0].includes('Fixkod'));
  assert.equal(lines[1], '• generate_document → utfört');
  assert.ok(lines[2].length < 2000);
  assert.ok(lines[3].endsWith('misslyckades'));
});

test('buildToolContext håller sig under taket och säger när det kapats', () => {
  const calls = Array.from({ length: 12 }, (_, i) => ({ tool: `t${i}`, args: '{}', result: 'z'.repeat(1400), ok: true }));
  const ctx = buildToolContext(calls);
  assert.ok(ctx.length <= CHAT_TOOL_CONTEXT_MAX_CHARS + 80);
  assert.ok(ctx.includes('underlaget är kapat'));
  assert.equal(buildToolContext([]), '');
});

test('selectToolContexts tar de nyaste först inom budgeten', () => {
  assert.deepEqual(selectToolContexts(['a'.repeat(10), undefined, 'b'.repeat(10), 'c'.repeat(10)], 25), [false, false, true, true]);
});

test('bara de senaste svaren behåller sitt underlag i den sparade tråden', () => {
  const msgs = Array.from({ length: 5 }, (_, i) => ({ role: 'assistant', content: `s${i}`, tool_context: `c${i}` }));
  const out = applyToolContextPersistBudget(msgs, 2);
  assert.deepEqual(out.map((m) => m.tool_context), [undefined, undefined, undefined, 'c3', 'c4']);
  assert.equal(msgs[0].tool_context, 'c0'); // indata orörd
});

test('klienten får varken underlag eller bilagetext', () => {
  const out = chatMessagesForClient([
    { role: 'user', content: 'x', chat_attachments: [{ name: 'a.txt', mime: 'text/plain', kind: 'text' as const, text: 'hemligt' }] },
    { role: 'assistant', content: 'y', tool_context: 'underlag' }
  ]);
  assert.equal(JSON.stringify(out).includes('hemligt'), false);
  assert.equal(JSON.stringify(out).includes('underlag'), false);
});

test('slimMessagesForSave tar bort underlag och äldre svars diagram', () => {
  const msgs = [
    { role: 'assistant', content: '1', visuals: [{}], generated_files: [{ preview_svg: '<svg/>', filename: 'a' }], tool_context: 'c' },
    { role: 'user', content: 'u' },
    { role: 'assistant', content: '2', visuals: [{}], tool_context: 'c' },
    { role: 'assistant', content: '3', visuals: [{}], tool_context: 'c' }
  ];
  const out = slimMessagesForSave(msgs);
  assert.equal(out[0].visuals, undefined);
  assert.equal(out[0].generated_files?.[0].preview_svg, undefined);
  assert.equal((out[0].generated_files?.[0] as { filename?: string }).filename, 'a');
  assert.equal(out[2].visuals?.length, 1);
  assert.equal(out[3].tool_context, undefined);
});

test('sammanfattningen läses tolerant och rundturen håller', () => {
  const raw = serializeThreadSummary({ upto: 12, text: 'Användaren vill ha en presentation.' });
  assert.deepEqual(parseThreadSummary(raw), { upto: 12, text: 'Användaren vill ha en presentation.' });
  assert.equal(parseThreadSummary('fri text från förr'), null);
  assert.equal(parseThreadSummary('{"v":1,"upto":0,"text":"x"}'), null);
  assert.equal(parseThreadSummary(undefined), null);
});

const turns = (n: number): Array<'user' | 'assistant'> => Array.from({ length: n * 2 }, (_, i) => (i % 2 === 0 ? 'user' : 'assistant'));

test('planHistory: korta trådar skickas ordagrant', () => {
  assert.deepEqual(planHistory(turns(10), null), { verbatimFrom: 0, summary: null, compact: null });
});

test('planHistory: långa trådar sammanfattas fram till de senaste turerna', () => {
  const plan = planHistory(turns(16), null, { keepRecent: 8, compactAfter: 14 });
  // 16 turer: de 8 senaste börjar på index 16.
  assert.deepEqual(plan.compact, { from: 0, to: 16 });
  assert.equal(plan.verbatimFrom, 16);
});

test('planHistory: en befintlig sammanfattning används tills tillräckligt många nya turer finns', () => {
  const stored = { upto: 16, text: 's' };
  const few = planHistory(turns(20), stored);
  assert.equal(few.compact, null);
  assert.equal(few.verbatimFrom, 16);
  const many = planHistory(turns(32), stored, { keepRecent: 8, compactAfter: 14 });
  assert.deepEqual(many.compact, { from: 16, to: 48 });
  // En sammanfattning som pekar förbi trådens slut bortses från.
  assert.equal(planHistory(turns(3), { upto: 99, text: 's' }).summary, null);
});

test('summaryTranscript och prefixet', () => {
  const t = summaryTranscript([{ role: 'user', content: 'Hej\ndär' }, { role: 'assistant', content: 'Svar' }]);
  assert.equal(t, 'ANVÄNDARE: Hej där\nASSISTENT: Svar');
  assert.ok(threadSummaryPrefix('x').includes('SAMMANFATTNING'));
});
