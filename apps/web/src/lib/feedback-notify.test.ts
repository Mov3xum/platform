import { test } from 'node:test';
import assert from 'node:assert/strict';

import { FEEDBACK_NOTIFY_DEFAULT, resolveFeedbackNotifyEmails } from './feedback-notify';

test('standardadressen gäller när inget är satt', () => {
  assert.deepEqual(resolveFeedbackNotifyEmails(undefined), [FEEDBACK_NOTIFY_DEFAULT]);
  assert.deepEqual(resolveFeedbackNotifyEmails('   '), [FEEDBACK_NOTIFY_DEFAULT]);
});

test('satta adresser ersätter standarden, utan dubbletter och i gemener', () => {
  assert.deepEqual(resolveFeedbackNotifyEmails('A@exempel.se; b@exempel.se,\na@exempel.se'), [
    'a@exempel.se',
    'b@exempel.se'
  ]);
});

test('off stänger av mejlen', () => {
  assert.deepEqual(resolveFeedbackNotifyEmails('off'), []);
  assert.deepEqual(resolveFeedbackNotifyEmails(' OFF '), []);
  assert.deepEqual(resolveFeedbackNotifyEmails('0'), []);
});

test('ett oläsbart värde faller tillbaka på standardadressen', () => {
  assert.deepEqual(resolveFeedbackNotifyEmails('inte-en-adress'), [FEEDBACK_NOTIFY_DEFAULT]);
});

test('den som lade upp kortet får inget mejl om sitt eget kort', () => {
  assert.deepEqual(resolveFeedbackNotifyEmails(undefined, 'Hampus@Movexum.se'), []);
  assert.deepEqual(resolveFeedbackNotifyEmails('a@exempel.se, b@exempel.se', 'b@exempel.se'), ['a@exempel.se']);
  assert.deepEqual(resolveFeedbackNotifyEmails(undefined, 'kollega@exempel.se'), [FEEDBACK_NOTIFY_DEFAULT]);
});
