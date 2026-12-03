import { test } from 'node:test';
import assert from 'node:assert/strict';
import { hasInterviewRequest, INTERVIEW_REQUEST, PROMPT_FORMULA, withInterviewRequest } from './prompt-guide';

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

test('intervjuraden läggs till en gång', () => {
  assert.equal(withInterviewRequest(''), INTERVIEW_REQUEST);
  const once = withInterviewRequest('Skriv ett brev.  \n');
  assert.equal(once, `Skriv ett brev.\n${INTERVIEW_REQUEST}`);
  assert.equal(withInterviewRequest(once), once);
  assert.ok(hasInterviewRequest('ställ FRÅGOR till mig först'));
  assert.ok(!hasInterviewRequest('Skriv ett brev.'));
});
