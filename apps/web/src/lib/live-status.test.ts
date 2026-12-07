import { test } from 'node:test';
import assert from 'node:assert/strict';
import { lastThoughtLine, liveStatusLine } from './live-status';

test('pågående steg vinner över resonemang och visar hur många fler som körs', () => {
  const line = liveStatusLine({
    steps: [
      { label: 'Läser bolagen', running: false },
      { label: 'Söker på internet', running: true },
      { label: 'Läser kapitalrundorna', detail: 'summa av amount_sek', running: true }
    ],
    thought: 'Jag behöver siffror.'
  });
  assert.equal(line.kind, 'step');
  assert.equal(line.text, 'Läser kapitalrundorna');
  assert.equal(line.meta, 'summa av amount_sek · +1 till');
  assert.equal(line.stepCount, 3);
});

test('utan pågående steg visas sista meningen i resonemanget', () => {
  const line = liveStatusLine({
    steps: [{ label: 'Läser bolagen', running: false }],
    thought: 'Först hämtar jag bolagen. Sedan jämför jag omsättningen mellan åren'
  });
  assert.equal(line.kind, 'thought');
  assert.equal(line.text, 'Sedan jämför jag omsättningen mellan åren');
});

test('lägesrad och reservtexter', () => {
  assert.equal(liveStatusLine({ steps: [], status: 'Sammanfattar tidigare delar av samtalet' }).kind, 'status');
  assert.equal(liveStatusLine({ steps: [] }).text, 'Tänker');
  assert.equal(liveStatusLine({ steps: [{ label: 'x', running: false }] }).text, 'Går igenom det som kom tillbaka');
});

test('lastThoughtLine städar markdown, håller en rad och visar slutet av en lång mening', () => {
  assert.equal(lastThoughtLine('**Plan:**\n\n- hämta `startups`'), 'hämta startups');
  const long = 'ord '.repeat(100).trim();
  const line = lastThoughtLine(long, 40);
  assert.ok(line.length <= 40);
  assert.ok(line.startsWith('…'));
  assert.ok(line.endsWith('ord'));
  assert.equal(lastThoughtLine('   '), '');
});

test('en mycket kort sista bit slås ihop med meningen före', () => {
  assert.equal(lastThoughtLine('Jag hämtar bolagen först. Sen'), 'Jag hämtar bolagen först. Sen');
});
