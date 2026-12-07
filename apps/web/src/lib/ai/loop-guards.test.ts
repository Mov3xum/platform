import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  brokenToolCall,
  capToolResult,
  chatReasoningEffort,
  shouldTryNextModel
} from './loop-guards';

test('giltiga och tomma argument släpps igenom', () => {
  assert.equal(brokenToolCall('generate_document', '{"title":"x"}', 'tool_calls'), null);
  assert.equal(brokenToolCall('memory_read', '', 'tool_calls'), null);
  assert.equal(brokenToolCall('memory_read', undefined, 'length'), null);
});

test('avklippt anrop förklaras och ekar inte argumenten', () => {
  const raw = '{"title":"Hemlig rubrik","slides":[{"title":"A"';
  const res = brokenToolCall('generate_document', raw, 'length');
  assert.ok(res);
  assert.equal(res.ok, false);
  assert.match(res.error, /klipptes av/);
  assert.match(res.error, /edit_document/);
  assert.ok(!res.error.includes('Hemlig rubrik'));
});

test('trasig JSON utan nått tak ger ett allmänt fel', () => {
  const res = brokenToolCall('create_task', '{"title":', 'stop');
  assert.ok(res);
  assert.match(res.error, /inte giltig JSON/);
});

test('verktygsresultat kapas med en synlig markering', () => {
  assert.equal(capToolResult('abc', 10), 'abc');
  const capped = capToolResult('x'.repeat(50), 10);
  assert.ok(capped.startsWith('x'.repeat(10) + '\n[AVKLIPPT'));
  assert.match(capped, /50 tecken/);
});

test('resonemangsnivå följer frågans svårighet och env', () => {
  assert.equal(chatReasoningEffort('low'), 'low');
  assert.equal(chatReasoningEffort('medium'), 'low');
  assert.equal(chatReasoningEffort('high'), 'medium');
  assert.equal(chatReasoningEffort('low', { MOVEXUM_CHAT_REASONING_EFFORT: 'HIGH' }), 'high');
  assert.equal(chatReasoningEffort('high', { MOVEXUM_CHAT_REASONING_EFFORT: 'default' }), undefined);
  assert.equal(chatReasoningEffort('high', { MOVEXUM_CHAT_REASONING_EFFORT: 'nonsens' }), 'medium');
});

test('nästa modell provas vid kapacitet och serverfel, inte vid avvisat anrop', () => {
  assert.equal(shouldTryNextModel(429), true);
  assert.equal(shouldTryNextModel(503), true);
  assert.equal(shouldTryNextModel(504), true);
  assert.equal(shouldTryNextModel(400), false);
  assert.equal(shouldTryNextModel(401), false);
  assert.equal(shouldTryNextModel(0), false);
});
