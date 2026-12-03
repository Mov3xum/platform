import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  countPlaceholders,
  findPlaceholders,
  hasInterviewRequest,
  INTERVIEW_REQUEST,
  nextPlaceholder,
  previousPlaceholder,
  PROMPT_FORMULA,
  promptTemplate,
  withInterviewRequest
} from './prompt-guide';

test('platshållare hittas i ordning', () => {
  const text = 'Gör en presentation om [ämne] för [målgrupp].';
  const found = findPlaceholders(text);
  assert.equal(found.length, 2);
  assert.equal(text.slice(found[0].start, found[0].end), '[ämne]');
  assert.equal(text.slice(found[1].start, found[1].end), '[målgrupp]');
  assert.equal(countPlaceholders(text), 2);
});

test('markdown-länkar, tomma och flerradiga hakparenteser är inte platshållare', () => {
  assert.equal(countPlaceholders('Se [vår webb](https://movexum.se) och [] samt [rad\nbrytning]'), 0);
  assert.equal(countPlaceholders('Ingen hakparentes alls'), 0);
});

test('nästa och föregående platshållare utgår från markören', () => {
  const text = 'A [ett] B [två] C';
  const first = nextPlaceholder(text, 0);
  assert.deepEqual(first, { start: 2, end: 7 });
  const second = nextPlaceholder(text, first!.end);
  assert.equal(text.slice(second!.start, second!.end), '[två]');
  assert.equal(nextPlaceholder(text, second!.end), null);
  assert.deepEqual(previousPlaceholder(text, second!.start), first);
  assert.equal(previousPlaceholder(text, first!.start), null);
});

test('formeln har fyra delar: uppgift och mål, kontext, ramar och kriterier, intervju', () => {
  assert.deepEqual(
    PROMPT_FORMULA.map((p) => p.key),
    ['task', 'context', 'frame', 'interview']
  );
  assert.deepEqual(
    PROMPT_FORMULA.map((p) => p.label),
    ['Uppgift och mål', 'Kontext', 'Ramar och kriterier', 'Intervju']
  );
  for (const p of PROMPT_FORMULA) assert.ok(p.hint.length > 10);
});

test('frågemallen byggs i fyra rader, med ev. tillägg sist', () => {
  const t = promptTemplate('Gör [vad].', '[underlag]', '[längd]');
  assert.deepEqual(t.split('\n'), [
    'Uppgift och mål: Gör [vad].',
    'Kontext: [underlag]',
    'Ramar: [längd]',
    `Intervju: ${INTERVIEW_REQUEST}`
  ]);
  assert.ok(promptTemplate('a', 'b', 'c', 'Texten:\n[klistra in]').endsWith('\n\nTexten:\n[klistra in]'));
});

test('intervjuraden läggs till en gång', () => {
  assert.equal(withInterviewRequest(''), INTERVIEW_REQUEST);
  const once = withInterviewRequest('Skriv ett brev.  \n');
  assert.equal(once, `Skriv ett brev.\n${INTERVIEW_REQUEST}`);
  assert.equal(withInterviewRequest(once), once);
  assert.ok(hasInterviewRequest('ställ FRÅGOR till mig först'));
  assert.ok(!hasInterviewRequest('Skriv ett brev.'));
});
