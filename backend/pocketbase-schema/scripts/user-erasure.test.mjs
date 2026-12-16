import { test } from 'node:test';
import assert from 'node:assert/strict';
import { userDeletionBlockers } from './lib/user-erasure.mjs';

const U = 'users_id';
const rel = (name, extra = {}) => ({ name, type: 'relation', collectionId: U, required: false, cascadeDelete: false, ...extra });

test('obligatorisk relation utan kaskad blockerar radering', () => {
  const cols = [
    { name: 'notes', fields: [rel('author', { required: true }), rel('editor')] },
    { name: 'chat_threads', fields: [rel('owner', { required: true, cascadeDelete: true })] },
    { name: 'startups', fields: [{ name: 'tenant', type: 'relation', collectionId: 'tenants', required: true }] },
    { name: 'agent_actions', fields: [rel('actor', { required: true })] }
  ];
  assert.deepEqual(userDeletionBlockers(cols, U), [
    { collection: 'agent_actions', field: 'actor' },
    { collection: 'notes', field: 'author' }
  ]);
});

test('valfria och kaskaderande relationer blockerar inte', () => {
  assert.deepEqual(userDeletionBlockers([{ name: 'x', fields: [rel('a'), rel('b', { required: true, cascadeDelete: true })] }], U), []);
  assert.deepEqual(userDeletionBlockers(undefined, U), []);
});

test('äldre schemaformat (options) läses också', () => {
  const cols = [{ name: 'old', schema: [{ name: 'by', type: 'relation', required: true, options: { collectionId: U, cascadeDelete: false } }] }];
  assert.deepEqual(userDeletionBlockers(cols, U), [{ collection: 'old', field: 'by' }]);
});
