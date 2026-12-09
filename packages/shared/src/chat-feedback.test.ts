import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  CHAT_FEEDBACK_REASON_MAX,
  chatFeedbackByMessage,
  cleanChatFeedbackReason,
  findRatableMessage,
  isChatFeedbackRating,
  isChatMessageKey,
  summarizeChatFeedback
} from './chat-feedback.ts';

test('isChatFeedbackRating: bara up och down', () => {
  assert.equal(isChatFeedbackRating('up'), true);
  assert.equal(isChatFeedbackRating('down'), true);
  assert.equal(isChatFeedbackRating('clear'), false);
  assert.equal(isChatFeedbackRating(''), false);
  assert.equal(isChatFeedbackRating(null), false);
});

test('isChatMessageKey: serverns ISO-tidsstämpel, inget annat', () => {
  assert.equal(isChatMessageKey(new Date().toISOString()), true);
  assert.equal(isChatMessageKey('2026-12-09T08:15:30.123Z'), true);
  assert.equal(isChatMessageKey('2026-12-09T08:15:30+01:00'), true);
  assert.equal(isChatMessageKey('2026-12-09'), false);
  assert.equal(isChatMessageKey('2026-12-09T08:15:30.123Z" || 1=1'), false);
  assert.equal(isChatMessageKey(''), false);
  assert.equal(isChatMessageKey(42), false);
});

test('cleanChatFeedbackReason: trimmar, kapar och maskar personnummer', () => {
  assert.equal(cleanChatFeedbackReason('  fel siffror  '), 'fel siffror');
  assert.equal(cleanChatFeedbackReason('gällde 19850101-1234'), 'gällde [REDACTED]');
  assert.equal(cleanChatFeedbackReason('rad 1\r\nrad 2'), 'rad 1\nrad 2');
  assert.equal(cleanChatFeedbackReason('a\u0000b'), 'ab');
  assert.equal(cleanChatFeedbackReason('x'.repeat(5000)).length, CHAT_FEEDBACK_REASON_MAX);
  assert.equal(cleanChatFeedbackReason(undefined), '');
  assert.equal(cleanChatFeedbackReason({}), '');
});

test('findRatableMessage: bara assistentsvar med exakt tidsstämpel', () => {
  const messages = [
    { role: 'user', at: '2026-12-09T08:00:00.000Z', content: 'fråga' },
    { role: 'assistant', at: '2026-12-09T08:00:05.000Z', content: 'svar' },
    { role: 'assistant', content: 'utan tid' }
  ];
  assert.equal(findRatableMessage(messages, '2026-12-09T08:00:05.000Z')?.content, 'svar');
  // Användarens eget meddelande kan inte betygsättas.
  assert.equal(findRatableMessage(messages, '2026-12-09T08:00:00.000Z'), null);
  assert.equal(findRatableMessage(messages, '2026-12-09T09:00:00.000Z'), null);
  assert.equal(findRatableMessage(null, '2026-12-09T08:00:05.000Z'), null);
});

test('chatFeedbackByMessage: uppslag per svar, ogiltiga rader släpps', () => {
  const map = chatFeedbackByMessage([
    { message_at: '2026-12-09T08:00:05.000Z', rating: 'down', reason: 'fel bolag' },
    { message_at: '2026-12-09T08:10:05.000Z', rating: 'up', reason: '' },
    { message_at: 'inte en tid', rating: 'up' },
    // @ts-expect-error okänt betyg ska släppas
    { message_at: '2026-12-09T08:20:05.000Z', rating: 'maybe' }
  ]);
  assert.deepEqual(map, {
    '2026-12-09T08:00:05.000Z': { rating: 'down', reason: 'fel bolag' },
    '2026-12-09T08:10:05.000Z': { rating: 'up', reason: undefined }
  });
});

test('summarizeChatFeedback: totaler, andel och grupper med flest tumme ned först', () => {
  const summary = summarizeChatFeedback([
    { rating: 'up', model: 'mistral-large-latest', agent: '' },
    { rating: 'down', model: 'mistral-large-latest', agent: 'agent1' },
    { rating: 'down', model: 'mistral-small-latest', agent: 'agent1' },
    { rating: 'down', model: 'mistral-small-latest' },
    { rating: 'up' }
  ]);
  assert.equal(summary.total, 5);
  assert.equal(summary.up, 2);
  assert.equal(summary.down, 3);
  assert.equal(summary.downRate, 0.6);
  assert.deepEqual(
    summary.byModel.map((g) => [g.key, g.up, g.down]),
    [
      ['mistral-small-latest', 0, 2],
      ['mistral-large-latest', 1, 1],
      ['', 1, 0]
    ]
  );
  assert.deepEqual(
    summary.byAgent.map((g) => [g.key, g.total, g.downRate]),
    [
      ['agent1', 2, 1],
      ['', 3, 1 / 3]
    ]
  );
});

test('summarizeChatFeedback: tomt underlag ger nollor utan division med noll', () => {
  const summary = summarizeChatFeedback([]);
  assert.deepEqual(summary, { total: 0, up: 0, down: 0, downRate: 0, byModel: [], byAgent: [] });
});
