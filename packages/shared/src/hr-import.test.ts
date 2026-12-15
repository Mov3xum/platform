import { test } from 'node:test';
import assert from 'node:assert/strict';
import { HR_IMPORT_COLUMNS, buildHrImportTemplateCsv, mapHrImportHeaders, parseHrImportRows } from './hr-import.ts';

test('import: rubriker mappas på etikett och alias, okända listas', () => {
  const { map, ignored } = mapHrImportHeaders(['E-post', 'Anställningsform', 'Anställd', 'Sysselsättningsgrad', 'Lön', 'Chef']);
  assert.equal(map.email, 0);
  assert.equal(map.employmentType, 1);
  assert.equal(map.startDate, 2);
  assert.equal(map.employmentPct, 3);
  assert.equal(map.managerEmail, 5);
  assert.deepEqual(ignored, ['Lön']);
});

test('import: mallen har alla kolumner och går att läsa tillbaka', () => {
  const csv = buildHrImportTemplateCsv().replace('﻿', '');
  const [header, example] = csv.trim().split('\r\n').map((l) => l.split(';'));
  assert.deepEqual(header, HR_IMPORT_COLUMNS.map((c) => c.label));
  const parsed = parseHrImportRows(header, [example]);
  assert.equal(parsed.error, undefined);
  assert.equal(parsed.rows.length, 1);
  assert.equal(parsed.rows[0].vacationDays, 30);
  assert.equal(parsed.rows[0].savedDays, 4);
  assert.equal(parsed.rows[0].managerEmail, 'chef@exempel.se');
});

test('import: rader tolkas tolerant och fel rapporteras per radnummer utan e-post', () => {
  const headers = ['E-post', 'Anställningsform', 'Startdatum', 'Slutdatum', 'Omfattning %', 'Chef (e-post)', 'Semesterdagar per år', 'Sparade dagar'];
  const parsed = parseHrImportRows(headers, [
    ['Anna@Exempel.se', 'Fast', '15/01/2021', '', '80 %', '', '', ''],
    ['erik@exempel.se', 'provanställning', '45200', '', '', 'anna@exempel.se', '25', '2,5'],
    ['', '', '', '', '', '', '', ''],
    ['inte-en-adress', 'Tillsvidare', '', '', '', '', '', ''],
    ['anna@exempel.se', 'Tillsvidare', '', '', '', '', '', ''],
    ['olle@exempel.se', 'Praktikant', '', '', '', '', '', ''],
    ['sara@exempel.se', 'Konsult', '2026-13-01', '', '', '', '', ''],
    ['pia@exempel.se', 'Visstid', '2026-02-01', '2026-01-01', '', '', '', '']
  ]);
  assert.equal(parsed.rows.length, 2);
  assert.deepEqual(parsed.rows[0], {
    line: 2,
    email: 'anna@exempel.se',
    employmentType: 'tillsvidare',
    startDate: '2021-01-15',
    endDate: '',
    employmentPct: 80,
    managerEmail: '',
    vacationDays: 0,
    savedDays: null
  });
  assert.equal(parsed.rows[1].startDate, '2023-10-01');
  assert.equal(parsed.rows[1].savedDays, 2.5);
  assert.equal(parsed.warnings.length, 5);
  for (const w of parsed.warnings) {
    assert.match(w, /^Rad \d+:/);
    assert.ok(!w.includes('@'), w);
  }
});

test('import: utan e-postkolumn avbryts importen', () => {
  const parsed = parseHrImportRows(['Namn', 'Startdatum'], [['Anna', '2021-01-01']]);
  assert.ok(parsed.error);
  assert.equal(parsed.rows.length, 0);
});
