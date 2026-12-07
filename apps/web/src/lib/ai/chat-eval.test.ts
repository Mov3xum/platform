import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  compareChatEval,
  gradeChatCase,
  gradeChatTurn,
  numbersInText,
  observeFromMessage,
  parseChatEvalCase,
  summarizeChatEval,
  type ChatEvalObserved
} from './chat-eval';

const seen = (over: Partial<ChatEvalObserved> = {}): ChatEvalObserved => ({
  text: 'Ni har 23 aktiva bolag.',
  tools: [{ tool: 'count_collection', ok: true }],
  sources: 0,
  files: [],
  failedWrites: 0,
  seconds: 4,
  ...over
});

test('numbersInText läser svenska tal', () => {
  assert.deepEqual(numbersInText('Totalt 1 240,5 kr, 23 bolag och 3,5 %'), [1240.5, 23, 3.5]);
  assert.deepEqual(numbersInText('1.240 st'), [1240]);
  assert.deepEqual(numbersInText('1 240 000 kr'), [1240000]);
});

test('en tur godkänns när alla förväntningar håller', () => {
  const r = gradeChatTurn(
    { prompt: 'x', expect: { tools_any: ['count_collection'], number: { value: 23 }, max_steps: 3, sources: false } },
    seen()
  );
  assert.equal(r.pass, true);
  assert.equal(r.score, 1);
});

test('fel tal, förbjudet verktyg och misslyckad skrivning fäller turen', () => {
  const r = gradeChatTurn(
    { prompt: 'x', expect: { number: { value: 25, tolerance: 1 }, forbid_tools: ['count_collection'] } },
    seen({ failedWrites: 1 })
  );
  assert.equal(r.pass, false);
  const failed = r.checks.filter((c) => !c.pass).map((c) => c.name);
  assert.deepEqual(failed, ['inte verktyg: count_collection', 'anger talet 25 ± 1', 'inga misslyckade skrivningar']);
});

test('ett serverfel ger "gav ett svar" som fel', () => {
  const r = gradeChatTurn({ prompt: 'x' }, seen({ text: '', error: 'HTTP 500' }));
  assert.equal(r.pass, false);
  assert.equal(r.checks[0].detail, 'HTTP 500');
});

test('rubric räknas bara när granskaren gett ett utslag', () => {
  const turn = { prompt: 'x', rubric: 'ska ange antal' };
  assert.equal(gradeChatTurn(turn, seen()).checks.length, 1);
  const judged = gradeChatTurn(turn, seen({ rubric: { pass: false, feedback: 'saknar antal' } }));
  assert.equal(judged.pass, false);
});

test('parseChatEvalCase: kortform och flera turer', () => {
  const single = parseChatEvalCase({ id: 'a', prompt: 'Hej', web: true });
  assert.equal(single.turns.length, 1);
  assert.equal(single.turns[0].web, true);
  const multi = parseChatEvalCase({ id: 'b', turns: [{ prompt: 'ett' }, { prompt: 'två' }] });
  assert.equal(multi.turns.length, 2);
  assert.throws(() => parseChatEvalCase({ prompt: 'utan id' }));
  assert.throws(() => parseChatEvalCase({ id: 'c', turns: [{ prompt: '' }] }));
});

test('ett fall där en tur aldrig kördes är underkänt', () => {
  const c = parseChatEvalCase({ id: 'm', turns: [{ prompt: 'ett' }, { prompt: 'två' }] });
  const r = gradeChatCase(c, [seen()]);
  assert.equal(r.pass, false);
  assert.equal(r.turns[1].checks[0].detail, 'Turen kördes inte.');
});

test('sammanfattning och jämförelse mellan körningar', () => {
  const c = parseChatEvalCase({ id: 'a', prompt: 'x', expect: { number: { value: 23 } } });
  const ok = gradeChatCase(c, [seen({ tokensIn: 900, tokensOut: 100 })]);
  const bad = gradeChatCase({ ...c, id: 'b' }, [seen({ text: 'Vet inte.' })]);
  const s = summarizeChatEval([ok, bad]);
  assert.equal(s.passed, 1);
  assert.equal(s.passRate, 0.5);
  assert.equal(s.failures[0].name, 'anger talet 23');
  assert.equal(ok.tokens, 1000);
  const diff = compareChatEval([{ ...ok, pass: false }, { ...bad, pass: true }], [ok, bad]);
  assert.deepEqual(diff, { fixed: ['a'], broken: ['b'] });
});

test('observeFromMessage plockar ut steg, källor, filer och misslyckade skrivningar', () => {
  const o = observeFromMessage(
    {
      content: 'Klart.',
      steps: [{ tool: 'web_search', ok: true }],
      sources: [{ url: 'https://scb.se' }],
      generated_files: [{ doc_kind: 'pptx' }],
      actions: [{ ok: false }, { ok: true }],
      model: 'mistral-large-latest',
      tokens_in: 10,
      tokens_out: 5
    },
    3.2
  );
  assert.equal(o.tools[0].tool, 'web_search');
  assert.equal(o.sources, 1);
  assert.deepEqual(o.files, ['pptx']);
  assert.equal(o.failedWrites, 1);
  assert.equal(observeFromMessage(undefined, 1, 'fel').error, 'fel');
});
