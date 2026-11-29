import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  classifyPbBuild,
  compareVersions,
  describePbBuild,
  findAdminScriptPath,
  parsePbVersionFromAdminJs,
  sameCommit
} from './lib/pb-build.mjs';

const SHA = '0ce625ff8eb47cb7be70c48850c0ac73bb8707f1';

test('404 = Coolifys standard-image (inte repots)', () => {
  assert.equal(classifyPbBuild({ status: 404 }, SHA).state, 'stock');
});

test('förväntad commit kör', () => {
  const r = classifyPbBuild({ status: 200, body: { image: 'movexum', build: SHA, pocketbase: '0.39.3', migrations: 'off' } }, SHA);
  assert.deepEqual(r, { state: 'current', build: SHA, pocketbase: '0.39.3', migrations: 'off' });
});

test('migrationsläget: bara on/off godtas', () => {
  assert.equal(classifyPbBuild({ status: 200, body: { image: 'movexum', build: SHA, migrations: 'on' } }, SHA).migrations, 'on');
  assert.equal(classifyPbBuild({ status: 200, body: { image: 'movexum', build: SHA, migrations: 'kanske' } }, SHA).migrations, null);
  assert.equal(classifyPbBuild({ status: 200, body: { image: 'movexum', build: SHA } }, SHA).migrations, null);
  assert.equal(classifyPbBuild({ status: 404 }, SHA).migrations, null);
});

test('äldre commit = restarten har inte slagit igenom', () => {
  const r = classifyPbBuild({ status: 200, body: { image: 'movexum', build: 'ce185bba63ea93ab', pocketbase: '0.23.4' } }, SHA);
  assert.equal(r.state, 'older');
});

test('utan förväntad commit räcker repots image', () => {
  const r = classifyPbBuild({ status: 200, body: { image: 'movexum', build: SHA } }, '');
  assert.equal(r.state, 'current');
});

test('lokal build eller tom markör = unmarked', () => {
  assert.equal(classifyPbBuild({ status: 200, body: { image: 'movexum', build: 'local' } }, SHA).state, 'unmarked');
  assert.equal(classifyPbBuild({ status: 200, body: { image: 'movexum', build: null } }, SHA).state, 'unmarked');
});

test('nätverksfel, 401 och främmande svar = unreachable', () => {
  assert.equal(classifyPbBuild({ status: 0 }, SHA).state, 'unreachable');
  assert.equal(classifyPbBuild({ status: 401, body: { message: 'x' } }, SHA).state, 'unreachable');
  assert.equal(classifyPbBuild({ status: 200, body: { build: SHA } }, SHA).state, 'unreachable');
});

test('sameCommit: kort sha matchar lång, för kort matchar aldrig', () => {
  assert.equal(sameCommit('0ce625f', SHA), true);
  assert.equal(sameCommit(SHA, '0CE625F'), true);
  assert.equal(sameCommit('0ce6', SHA), false);
  assert.equal(sameCommit('ce185bb', SHA), false);
});

test('admin-UI: skriptets sökväg och version', () => {
  const html = '<script type="module" crossorigin src="./assets/index-T9fW_8hU.js"></script>';
  assert.equal(findAdminScriptPath(html), 'assets/index-T9fW_8hU.js');
  assert.equal(findAdminScriptPath('<html></html>'), null);
  assert.equal(parsePbVersionFromAdminJs(',o.textContent="PocketBase v0.23.4",p('), '0.23.4');
  assert.equal(parsePbVersionFromAdminJs('inget här'), null);
});

test('compareVersions', () => {
  assert.ok(compareVersions('0.30.1', '0.23.4') > 0);
  assert.ok(compareVersions('0.23.4', '0.23.10') < 0);
  assert.equal(compareVersions('0.23.4', '0.23.4'), 0);
});

test('describePbBuild säger vad som är fel för standard-imagen', () => {
  assert.match(describePbBuild({ state: 'stock', build: null, pocketbase: null }), /INTE repots image/);
  assert.match(describePbBuild({ state: 'current', build: SHA, pocketbase: '0.39.3', migrations: 'off' }), /0ce625f.*bara hooks/);
});
