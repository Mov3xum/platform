import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isValidTurnId, registerTurn, releaseTurn, runningTurnCount, stopTurn } from './turn-abort';

test('stopTurn avbryter bara ägarens egen tur', () => {
  const c = registerTurn('turn-aaaaaaaa', 'user1');
  assert.equal(stopTurn('turn-aaaaaaaa', 'user2'), false);
  assert.equal(c.signal.aborted, false);
  assert.equal(stopTurn('turn-aaaaaaaa', 'user1'), true);
  assert.equal(c.signal.aborted, true);
  releaseTurn('turn-aaaaaaaa');
  assert.equal(stopTurn('turn-aaaaaaaa', 'user1'), false);
});

test('okänd tur ger false', () => {
  assert.equal(stopTurn('finns-inte-alls', 'user1'), false);
});

test('gamla turer rensas när nya registreras', () => {
  const before = runningTurnCount();
  registerTurn('turn-gammal-1', 'u', 0);
  registerTurn('turn-ny-000001', 'u', 31 * 60 * 1000);
  assert.equal(runningTurnCount(), before + 1);
  releaseTurn('turn-ny-000001');
});

test('isValidTurnId', () => {
  assert.equal(isValidTurnId('abcDEF12-_xyz'), true);
  assert.equal(isValidTurnId('kort'), false);
  assert.equal(isValidTurnId('med mellanslag 123'), false);
  assert.equal(isValidTurnId(42), false);
});
