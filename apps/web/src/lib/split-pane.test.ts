import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CHAT_DOC_SPLIT, clampSplit, parseStoredSplit, splitFromPointer } from './split-pane';

test('andelen kläms så att båda ytorna får sin minsta bredd', () => {
  const total = 1400;
  assert.equal(clampSplit(0.5, total, CHAT_DOC_SPLIT), 0.5);
  assert.equal(clampSplit(0.01, total, CHAT_DOC_SPLIT), 300 / 1400);
  assert.equal(clampSplit(0.99, total, CHAT_DOC_SPLIT), 1 - 420 / 1400);
});

test('en yta som inte rymmer båda minimibredderna delas i förhållande till dem', () => {
  const f = clampSplit(0.9, 600, CHAT_DOC_SPLIT);
  assert.equal(f, 300 / 720);
  assert.equal(clampSplit(0.1, 600, CHAT_DOC_SPLIT), f);
});

test('okänd bredd eller ogiltig andel ger ett rimligt värde', () => {
  assert.equal(clampSplit(Number.NaN, 0, CHAT_DOC_SPLIT), 0.5);
  assert.equal(clampSplit(2, 0, CHAT_DOC_SPLIT), 0.9);
  assert.equal(splitFromPointer(100, 0, CHAT_DOC_SPLIT), 0.5);
});

test('pekarens läge blir en andel inom gränserna', () => {
  assert.equal(splitFromPointer(700, 1400, CHAT_DOC_SPLIT), 0.5);
  assert.equal(splitFromPointer(-50, 1400, CHAT_DOC_SPLIT), 300 / 1400);
  assert.equal(splitFromPointer(5000, 1400, CHAT_DOC_SPLIT), 1 - 420 / 1400);
});

test('sparat värde tolkas strikt', () => {
  assert.equal(parseStoredSplit('0.42'), 0.42);
  for (const bad of [null, undefined, '', ' ', 'abc', '0', '1', '-0.3', '12']) assert.equal(parseStoredSplit(bad), null, String(bad));
});
