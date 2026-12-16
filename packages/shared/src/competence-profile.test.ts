import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  competenceProfileChecklist,
  competenceTagsByLevel,
  myActiveTeams,
  topCompetenceTags
} from './competence-profile';
import { computeTeamLoads } from './competence-tags';
import type { UserCompetenceTag } from './competence-tags';

const NOW = new Date('2026-12-16T10:00:00Z');
const tag = (t: string, level: UserCompetenceTag['level']): UserCompetenceTag => ({ tag: t, area: 'annat', level });

test('tom profil: inget klart, obligatoriska punkter saknas', () => {
  const r = competenceProfileChecklist(
    { title: '', bio: '', tags: [], developmentInterests: [], updatedAt: null },
    NOW
  );
  assert.equal(r.percent, 0);
  assert.equal(r.requiredDone, false);
  assert.ok(r.items.find((i) => i.key === 'tags')!.hint.includes('föreslås du inte'));
});

test('komplett profil: 100 %, inga hintar', () => {
  const r = competenceProfileChecklist(
    {
      title: 'Affärscoach',
      bio: 'Tjugo år inom tillverkande industri och finansiering.',
      tags: [tag('a', 'expert'), tag('b', 'contribute'), tag('c', 'strong')],
      developmentInterests: ['eic'],
      updatedAt: '2026-11-01T00:00:00Z'
    },
    NOW
  );
  assert.equal(r.percent, 100);
  assert.equal(r.requiredDone, true);
  assert.ok(r.items.every((i) => i.hint === ''));
});

test('bara "Kan bidra" räcker inte; gammal profil är inte aktuell', () => {
  const r = competenceProfileChecklist(
    {
      title: 'Coach',
      bio: '',
      tags: [tag('a', 'contribute'), tag('b', 'contribute'), tag('c', 'contribute')],
      developmentInterests: [],
      updatedAt: '2025-01-01T00:00:00Z'
    },
    NOW
  );
  assert.equal(r.items.find((i) => i.key === 'depth')!.done, false);
  assert.equal(r.items.find((i) => i.key === 'fresh')!.done, false);
  assert.ok(r.items.find((i) => i.key === 'fresh')!.hint.includes('dagar'));
  assert.equal(r.requiredDone, false);
  // Valfria punkter påverkar inte requiredDone.
  const ok = competenceProfileChecklist(
    {
      title: 'Coach',
      bio: '',
      tags: [tag('a', 'strong'), tag('b', 'contribute'), tag('c', 'contribute')],
      developmentInterests: [],
      updatedAt: '2026-12-01T00:00:00Z'
    },
    NOW
  );
  assert.equal(ok.requiredDone, true);
  assert.ok(ok.percent < 100);
});

test('grupperingen per nivå: expert först, bokstavsordning inom nivån', () => {
  const groups = competenceTagsByLevel([tag('b', 'strong'), tag('z', 'expert'), tag('a', 'strong')]);
  assert.deepEqual(groups.map((g) => g.level), ['expert', 'strong', 'contribute']);
  assert.deepEqual(groups[1].tags.map((t) => t.tag), ['a', 'b']);
  assert.deepEqual(topCompetenceTags([tag('b', 'strong'), tag('z', 'expert'), tag('a', 'contribute')], 2).map((t) => t.tag), ['z', 'b']);
});

test('mina team följer samma regel som belastningen', () => {
  const rows = [
    { id: '1', title: 'Pitch', status: 'in_progress', issuer: 'x', participants_json: [{ user_id: 'u', role: 'lead' }] },
    { id: '2', title: 'Allabolag', status: 'review', issuer: 'x', recipients: ['u'] },
    { id: '3', title: 'Klar', status: 'done', issuer: 'u' },
    { id: '4', title: 'Annat', status: 'in_progress', issuer: 'y' },
    { id: '5', title: '', status: 'preparation', issuer: 'u' }
  ];
  const teams = myActiveTeams(rows, 'u');
  assert.deepEqual(teams.map((t) => t.id), ['5', '1', '2']);
  assert.equal(teams[0].title, 'Namnlöst team');
  assert.equal(teams[0].leading, true);
  assert.equal(teams[2].leading, false);
  const load = computeTeamLoads(rows).get('u');
  assert.equal(load?.active, teams.length);
  assert.equal(load?.leading, teams.filter((t) => t.leading).length);
  assert.deepEqual(myActiveTeams(rows, ''), []);
});
