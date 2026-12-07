import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseReasoningEffort, reasoningEffortParam, shouldRetryWithoutReasoning } from './reasoning-effort';

test('parseReasoningEffort: bara kända nivåer', () => {
  assert.equal(parseReasoningEffort(' LOW '), 'low');
  assert.equal(parseReasoningEffort('high'), 'high');
  assert.equal(parseReasoningEffort('none'), null);
  assert.equal(parseReasoningEffort(undefined), null);
});

test('reasoningEffortParam: Large tar nivån, Small tar none/high', () => {
  assert.equal(reasoningEffortParam('mistral-large-latest', 'low'), 'low');
  assert.equal(reasoningEffortParam('mistral-medium-latest', 'medium'), 'medium');
  assert.equal(reasoningEffortParam('mistral-small-latest', 'low'), 'none');
  assert.equal(reasoningEffortParam('mistral-small-latest', 'medium'), 'high');
});

test('shouldRetryWithoutReasoning: bara avvisade anrop', () => {
  assert.equal(shouldRetryWithoutReasoning(400), true);
  assert.equal(shouldRetryWithoutReasoning(422), true);
  assert.equal(shouldRetryWithoutReasoning(429), false);
  assert.equal(shouldRetryWithoutReasoning(401), false);
  assert.equal(shouldRetryWithoutReasoning(503), false);
});
