import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ANALYSIS_RETRY_HINT, runAnalysisStep, type AnalysisModelResponse, type AnalysisStepSpec } from './analysis-step';

interface Result {
  summary: string;
  items: string[];
}

const MESSAGES = { configuration: 'c', invalid_output: 'i', unavailable: 'u', empty_output: 'e', timeout: 't' };

function spec(call: AnalysisStepSpec<Result>['call'], over: Partial<AnalysisStepSpec<Result>> = {}): AnalysisStepSpec<Result> {
  return {
    event: 'test.step',
    tag: 'test',
    step: 'materiality',
    models: ['large', 'medium'],
    system: 'sys',
    user: 'usr',
    temperature: 0.2,
    maxTokens: 100,
    timeoutMs: 240_000,
    maxRetries: 2,
    promptVersion: 'v',
    messages: MESSAGES,
    normalize: (raw) => {
      const r = raw as Record<string, unknown>;
      return { summary: typeof r.summary === 'string' ? r.summary : '', items: Array.isArray(r.items) ? (r.items as string[]) : [] };
    },
    usable: (r) => r.items.length > 0,
    call,
    sleep: async () => {},
    ...over
  };
}

const res = (text: string, finishReason = 'stop', modelUsed = 'large'): AnalysisModelResponse => ({ text, finishReason, modelUsed, usage: { prompt_tokens: 10, completion_tokens: 5 } });
const FULL = JSON.stringify({ summary: 's', items: ['a', 'b', 'c'] });

test('komplett svar: ett anrop, inget omförsök', async () => {
  let calls = 0;
  const out = await runAnalysisStep(spec(async () => (calls++, res(FULL))));
  assert.equal(calls, 1);
  assert.deepEqual(out.result, { summary: 's', items: ['a', 'b', 'c'] });
  assert.equal(out.partial, undefined);
  assert.equal(out.errorKind, undefined);
});

test('avklippt svar: nytt försök med uppmaning om kortare svar och reservmodellen först', async () => {
  const seen: Array<{ models: string[]; last: string }> = [];
  const out = await runAnalysisStep(
    spec(async (models, messages) => {
      seen.push({ models, last: messages[messages.length - 1].content });
      return seen.length === 1 ? res(FULL.slice(0, FULL.length - 6), 'length') : res(FULL, 'stop', models[0]);
    })
  );
  assert.equal(seen.length, 2);
  assert.deepEqual(seen[0].models, ['large', 'medium']);
  assert.equal(seen[0].last, 'usr');
  assert.deepEqual(seen[1].models, ['medium', 'large']);
  assert.equal(seen[1].last, ANALYSIS_RETRY_HINT);
  assert.equal(out.partial, undefined);
  assert.equal(out.result?.items.length, 3);
  assert.deepEqual(out.usage, { tokensIn: 20, tokensOut: 10 });
});

test('alla försök avklippta: det lagade svaret används, märkt partial', async () => {
  let calls = 0;
  const out = await runAnalysisStep(spec(async () => (calls++, res('{"summary":"s","items":["a","b","c', 'length'))));
  assert.equal(calls, 3);
  assert.equal(out.partial, true);
  assert.deepEqual(out.result, { summary: 's', items: ['a', 'b'] });
  assert.match(out.diagnostic ?? '', /avslut=length/);
});

test('inget läsbart alls: empty_output efter tre försök; oanvändbart objekt: invalid_output', async () => {
  let calls = 0;
  const empty = await runAnalysisStep(spec(async () => (calls++, res(''))));
  assert.equal(calls, 3);
  assert.equal(empty.result, null);
  assert.equal(empty.errorKind, 'empty_output');
  assert.match(empty.diagnostic ?? '', /ingen JSON/);
  const invalid = await runAnalysisStep(spec(async () => res('{"summary":"s","items":[]}')));
  assert.equal(invalid.errorKind, 'invalid_output');
});

test('JSON som ser komplett ut men avslutades med length räknas som avklippt', async () => {
  let calls = 0;
  const out = await runAnalysisStep(spec(async () => (calls++, calls === 1 ? res(FULL, 'length') : res(FULL))));
  assert.equal(calls, 2);
  assert.equal(out.partial, undefined);
});

test('leverantörsfel: omförsök vid 503, konfigurationsfel direkt, 400 ger unavailable', async () => {
  let calls = 0;
  const ok = await runAnalysisStep(
    spec(async () => {
      calls++;
      if (calls < 3) throw Object.assign(new Error('x'), { status: 503 });
      return res(FULL);
    })
  );
  assert.equal(calls, 3);
  assert.ok(ok.result);

  const conf = await runAnalysisStep(spec(async () => Promise.reject(Object.assign(new Error('MISTRAL_API_KEY saknas'), { status: 0 }))));
  assert.equal(conf.errorKind, 'configuration');

  calls = 0;
  const bad = await runAnalysisStep(spec(async () => (calls++, Promise.reject(Object.assign(new Error('bad'), { status: 400 })))));
  assert.equal(calls, 1);
  assert.equal(bad.errorKind, 'unavailable');
});

test('tidsgränsen nås: det som hann strömmas räddas, annars timeout', async () => {
  const hang = () => new Promise<AnalysisModelResponse>(() => {});
  const saved = await runAnalysisStep(
    spec(
      async (_m, _msg, o) => {
        o.onText('{"summary":"s","items":["a","b');
        return hang();
      },
      { timeoutMs: 30 }
    )
  );
  assert.equal(saved.partial, true);
  assert.deepEqual(saved.result?.items, ['a']);

  const none = await runAnalysisStep(spec(hang, { timeoutMs: 30 }));
  assert.equal(none.errorKind, 'timeout');
});

test('för lite tid kvar: inget nytt försök', async () => {
  let t = 0;
  let calls = 0;
  const out = await runAnalysisStep(
    spec(
      async () => {
        calls++;
        t += 210_000;
        return res('', 'stop');
      },
      { now: () => t }
    )
  );
  assert.equal(calls, 1);
  assert.equal(out.errorKind, 'empty_output');
  assert.match(out.diagnostic ?? '', /för lite tid kvar/);
});
