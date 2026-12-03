import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CHAT_PREFILL_MAX } from '@platform/shared';
import { COMM_AGENTS, COMM_BRAND_GUIDE, commAgentToolRecord } from './agents';
import { getTemplate } from '../documents/templates';
import { countPlaceholders } from './prompt-guide';

test('agenterna har unika nycklar med comm_-prefix', () => {
  const keys = COMM_AGENTS.map((a) => a.key);
  assert.equal(new Set(keys).size, keys.length);
  for (const k of keys) assert.match(k, /^comm_[a-z_]+$/);
});

test('varje agent bär Movexums profil, riskklass och giltiga mallar', () => {
  for (const a of COMM_AGENTS) {
    assert.ok(a.system_prompt.includes(COMM_BRAND_GUIDE), `${a.key}: profilen saknas`);
    assert.match(a.description, /Riskklass/);
    for (const t of a.templates) assert.ok(getTemplate(t), `${a.key}: mallen ${t} finns inte`);
    assert.ok(a.starterPrompt.length > 0 && a.starterPrompt.length <= CHAT_PREFILL_MAX);
    // Uppgiftsmallen får bara referera webbkällor agenten hämtar.
    for (const m of a.prompt_template.matchAll(/\{\{web\.([a-z_]+)\}\}/g)) {
      assert.ok(a.web_sources.includes(m[1] as never), `${a.key}: {{web.${m[1]}}} hämtas inte`);
    }
  }
});

test('raden till tools: chattagent för personalen, aldrig portföljkontext', () => {
  for (const a of COMM_AGENTS) {
    const rec = commAgentToolRecord(a);
    assert.equal(rec.category, 'ai_system_wide');
    assert.equal(rec.requires_startup, false);
    assert.equal(rec.active, true);
    assert.deepEqual(rec.roles_allowed, ['admin', 'incubator_lead', 'coach', 'mentor']);
    assert.doesNotMatch(String(rec.prompt_template), /\{\{\s*portfolio/);
  }
});

test('varje agent har skrivhjälp: vad frågan bör innehålla och exempel som ryms i rutan', () => {
  for (const a of COMM_AGENTS) {
    assert.ok(a.guide.include.length >= 3 && a.guide.include.length <= 6, `${a.key}: 3–6 delar`);
    for (const part of a.guide.include) assert.ok(part.label && part.hint, `${a.key}: del utan text`);
    assert.ok(a.guide.examples.length >= 2, `${a.key}: minst två exempel`);
    for (const ex of a.guide.examples) {
      assert.ok(ex.trim().length > 40 && ex.length <= CHAT_PREFILL_MAX, `${a.key}: exemplets längd`);
    }
    // Den förifyllda frågan är en mall med platshållare att byta ut.
    assert.ok(countPlaceholders(a.starterPrompt) >= 2, `${a.key}: frågemallen saknar platshållare`);
  }
});

test('portalens rutnät går jämnt upp: nio mallar och sex skrivagenter', () => {
  assert.equal(COMM_AGENTS.filter((a) => a.group === 'mallar').length, 9);
  assert.equal(COMM_AGENTS.filter((a) => a.group === 'skriv').length, 6);
});

test('e-postsignaturen finns som mall och hittar aldrig på kontaktuppgifter', () => {
  const sig = COMM_AGENTS.find((a) => a.key === 'comm_signatur');
  assert.ok(sig);
  assert.equal(sig.group, 'mallar');
  assert.match(sig.system_prompt, /hitta aldrig på/);
});
