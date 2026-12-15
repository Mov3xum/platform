import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ALL_ROLES, coreModules } from '@platform/shared';
import {
  SWITCHABLE_ROLES,
  SWITCHABLE_ROLE_HINT,
  canSwitchRoles,
  cleanRoleViewChoice,
  modulesForRoleView,
  parseRoleSwitchPolicy,
  parseRoleView,
  roleViewCookieOptions,
  serializeRoleView
} from './role-switch';

const STARTUP = 'abcdefghij12345';

test('alla roller utom admin går att växla till, och var och en har en förklaring', () => {
  assert.deepEqual([...SWITCHABLE_ROLES].sort(), ALL_ROLES.filter((r) => r !== 'admin').sort());
  for (const role of SWITCHABLE_ROLES) assert.ok(SWITCHABLE_ROLE_HINT[role].length > 0);
});

test('admin kan aldrig väljas genom cookien', () => {
  assert.equal(cleanRoleViewChoice('admin', undefined), null);
  assert.equal(parseRoleView(encodeURIComponent(JSON.stringify({ v: 1, role: 'admin' }))), null);
  assert.equal(parseRoleView(JSON.stringify({ v: 1, role: 'superuser' })), null);
});

test('en bolagsmedlem kräver ett bolag med giltigt id', () => {
  assert.equal(cleanRoleViewChoice('startup_member', undefined), null);
  assert.equal(cleanRoleViewChoice('startup_member', ''), null);
  assert.equal(cleanRoleViewChoice('startup_member', 'abc" || tenant != "'), null);
  assert.equal(cleanRoleViewChoice('startup_member', STARTUP.toUpperCase()), null);
  assert.deepEqual(cleanRoleViewChoice('startup_member', STARTUP), { role: 'startup_member', startupId: STARTUP });
});

test('övriga roller bär aldrig ett bolag', () => {
  assert.deepEqual(cleanRoleViewChoice('partner', STARTUP), { role: 'partner' });
  assert.deepEqual(parseRoleView(JSON.stringify({ v: 1, role: 'coach', startup: STARTUP })), { role: 'coach' });
});

test('cookien går runt: serialisera och tolka', () => {
  const member = { role: 'startup_member' as const, startupId: STARTUP };
  assert.deepEqual(parseRoleView(serializeRoleView(member)), member);
  assert.deepEqual(parseRoleView(serializeRoleView({ role: 'partner' })), { role: 'partner' });
});

test('skräp i cookien ger inget val', () => {
  for (const raw of [undefined, null, '', 'partner', '{', '[]', 'null', '{"role":"partner"}', '{"v":2,"role":"partner"}', 'x'.repeat(500)]) {
    assert.equal(parseRoleView(raw), null);
  }
});

test('policyn: tomt = alla administratörer, lista = bara de, off = ingen', () => {
  assert.deepEqual(parseRoleSwitchPolicy(undefined), { mode: 'admins' });
  assert.deepEqual(parseRoleSwitchPolicy('  '), { mode: 'admins' });
  assert.deepEqual(parseRoleSwitchPolicy('OFF'), { mode: 'off' });
  assert.deepEqual(parseRoleSwitchPolicy('A@Example.se, b@example.se'), {
    mode: 'list',
    emails: ['a@example.se', 'b@example.se']
  });
  // Ett värde utan en enda adress stänger av i stället för att öppna för alla.
  assert.deepEqual(parseRoleSwitchPolicy('ja'), { mode: 'off' });
});

test('bara en riktig administratör får växla', () => {
  const admins = parseRoleSwitchPolicy('');
  assert.equal(canSwitchRoles(['admin'], 'a@example.se', admins), true);
  assert.equal(canSwitchRoles(['admin', 'coach'], 'a@example.se', admins), true);
  assert.equal(canSwitchRoles(['incubator_lead'], 'a@example.se', admins), false);
  assert.equal(canSwitchRoles(['startup_member'], 'a@example.se', admins), false);
  assert.equal(canSwitchRoles([], 'a@example.se', admins), false);
  assert.equal(canSwitchRoles(undefined, 'a@example.se', admins), false);
});

test('en lista begränsar till de namngivna administratörerna', () => {
  const list = parseRoleSwitchPolicy('a@example.se');
  assert.equal(canSwitchRoles(['admin'], 'A@example.se', list), true);
  assert.equal(canSwitchRoles(['admin'], 'b@example.se', list), false);
  assert.equal(canSwitchRoles(['admin'], '', list), false);
  // Adressen i listan ger ingenting utan rollen.
  assert.equal(canSwitchRoles(['coach'], 'a@example.se', list), false);
  assert.equal(canSwitchRoles(['admin'], 'a@example.se', parseRoleSwitchPolicy('off')), false);
});

test('sidmenyn för en visad roll innehåller bara moduler som rollen får', () => {
  for (const role of SWITCHABLE_ROLES) {
    const modules = modulesForRoleView(role);
    assert.ok(modules.length > 0, role);
    for (const id of modules) {
      const mod = coreModules.find((m) => m.id === id);
      assert.ok(mod, `${role}: okänd modul ${id}`);
      assert.ok(mod.rolesAllowed.includes(role), `${role} får inte ${id}`);
    }
  }
});

test('cookien är httpOnly och tas bort med maxAge 0', () => {
  const set = roleViewCookieOptions(true);
  assert.equal(set.httpOnly, true);
  assert.equal(set.sameSite, 'lax');
  assert.equal(set.secure, true);
  assert.equal(set.path, '/');
  assert.ok(set.maxAge > 0);
  assert.equal(roleViewCookieOptions(false, 0).maxAge, 0);
});
