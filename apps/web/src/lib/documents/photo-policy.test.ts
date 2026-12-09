import { test } from 'node:test';
import assert from 'node:assert/strict';
import { documentPhotoCapacity, documentPhotoSlots, isCommAgentKey } from './photo-policy';
import { DOCUMENT_TEMPLATES } from './templates';

test('presentationer får alltid foton', () => {
  assert.equal(documentPhotoSlots({ kind: 'pptx' }), 4);
  assert.equal(documentPhotoSlots({ kind: 'pptx' }, { template: 'board_deck' }), 4);
});

test('ett vanligt Word-/PDF-dokument får inget foto', () => {
  assert.equal(documentPhotoSlots({ kind: 'pdf' }), 0);
  assert.equal(documentPhotoSlots({ kind: 'docx' }), 0);
  for (const template of ['quarterly_report', 'investor_onepager', 'company_profile', 'coach_briefing', 'status_memo', 'report']) {
    assert.equal(documentPhotoSlots({ kind: 'pdf' }, { template }), 0, template);
  }
  assert.equal(documentPhotoSlots({ kind: 'pdf' }, { template: 'finns_inte' }), 0);
});

test('Kommunikationens mallar får omslagsfoto', () => {
  for (const template of ['program_onepager', 'press_release', 'event_invitation', 'event_program', 'communication_plan']) {
    assert.equal(documentPhotoSlots({ kind: 'pdf' }, { template }), 1, template);
  }
});

test('portalens agent eller ett uttryckligt val ger omslagsfoto', () => {
  assert.equal(documentPhotoSlots({ kind: 'pdf' }, { template: 'quarterly_report', commAgent: true }), 1);
  assert.equal(documentPhotoSlots({ kind: 'docx' }, { explicit: true }), 1);
});

test('kalkylblad och brev får aldrig foton', () => {
  const all = { template: 'press_release', commAgent: true, explicit: true };
  assert.equal(documentPhotoSlots({ kind: 'xlsx' }, all), 0);
  assert.equal(documentPhotoSlots({ kind: 'docx', letter: {} }, all), 0);
  assert.equal(documentPhotoCapacity({ kind: 'xlsx' }), 0);
  assert.equal(documentPhotoCapacity({ kind: 'pdf' }), 1);
});

test('bara Word-/PDF-mallar under Kommunikation är märkta med omslagsfoto', () => {
  const marked = DOCUMENT_TEMPLATES.filter((t) => t.coverPhoto);
  assert.deepEqual(
    marked.map((t) => t.id).sort(),
    ['communication_plan', 'event_invitation', 'event_program', 'press_release', 'program_onepager']
  );
  for (const t of marked) {
    assert.ok(t.kind === 'pdf' || t.kind === 'docx', t.id);
    assert.ok(!t.letter, t.id);
  }
});

test('känner igen portalens agenter på nyckeln', () => {
  assert.equal(isCommAgentKey('comm_rapport'), true);
  assert.equal(isCommAgentKey('ai_quarterly_report'), false);
  assert.equal(isCommAgentKey(undefined), false);
});
