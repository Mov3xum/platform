import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  describeAccept,
  dragHasFiles,
  dropMessage,
  fileExtension,
  fileMatchesAccept,
  parseAccept,
  selectDroppedFiles
} from './file-drop';

const f = (name: string, type = '') => ({ name, type });

test('dragHasFiles: bara dragningar som bär filer', () => {
  assert.equal(dragHasFiles(['Files']), true);
  assert.equal(dragHasFiles(['text/plain', 'Files']), true);
  assert.equal(dragHasFiles(['text/plain', 'text/uri-list']), false);
  assert.equal(dragHasFiles(['application/x-movexum-doc']), false);
  assert.equal(dragHasFiles(null), false);
  assert.equal(dragHasFiles([]), false);
});

test('fileExtension: sista ändelsen i gemener, inget för dolda filer', () => {
  assert.equal(fileExtension('Rapport.Q3.PDF'), 'pdf');
  assert.equal(fileExtension('utan-andelse'), '');
  assert.equal(fileExtension('.gitignore'), '');
  assert.equal(fileExtension('slutar.'), '');
});

test('parseAccept: trimmar och gör gemener', () => {
  assert.deepEqual(parseAccept(' .PDF, image/* ,text/csv,'), ['.pdf', 'image/*', 'text/csv']);
  assert.deepEqual(parseAccept(''), []);
  assert.deepEqual(parseAccept(undefined), []);
});

test('fileMatchesAccept: tomt accept godtar allt', () => {
  assert.equal(fileMatchesAccept(f('vad-som-helst.exe'), ''), true);
  assert.equal(fileMatchesAccept(f('mapp'), undefined), true);
});

test('fileMatchesAccept: ändelse, exakt typ och jokertyp', () => {
  assert.equal(fileMatchesAccept(f('a.PDF', 'application/pdf'), '.pdf,.docx'), true);
  assert.equal(fileMatchesAccept(f('a.exe', 'application/x-msdownload'), '.pdf,.docx'), false);
  assert.equal(fileMatchesAccept(f('bild.png', 'image/png'), 'image/png,image/jpeg'), true);
  assert.equal(fileMatchesAccept(f('bild.gif', 'image/gif'), 'image/png,image/jpeg'), false);
  assert.equal(fileMatchesAccept(f('bild.gif', 'image/gif'), 'image/*'), true);
  assert.equal(fileMatchesAccept(f('film.mp4', 'video/mp4'), 'image/*'), false);
});

test('fileMatchesAccept: filer utan rapporterad typ bedöms på ändelsen', () => {
  // Windows rapporterar ingen typ för .md.
  assert.equal(fileMatchesAccept(f('anteckning.md', ''), 'text/plain,text/markdown'), true);
  // Excel märker .csv som sin egen typ.
  assert.equal(fileMatchesAccept(f('lista.csv', 'application/vnd.ms-excel'), 'text/csv'), true);
  assert.equal(fileMatchesAccept(f('bild.jpeg', ''), 'image/*'), true);
  assert.equal(fileMatchesAccept(f('okand.xyz', ''), 'text/plain'), false);
  // En mapp har varken ändelse eller typ.
  assert.equal(fileMatchesAccept(f('Min mapp', ''), '.pdf,image/*'), false);
});

test('selectDroppedFiles: en fil i taget utan multiple', () => {
  const res = selectDroppedFiles([f('a.pdf'), f('b.pdf'), f('c.exe')], { accept: '.pdf' });
  assert.deepEqual(res.accepted.map((x) => x.name), ['a.pdf']);
  assert.deepEqual(res.rejected, ['c.exe']);
  assert.equal(res.overflow, 1);
});

test('selectDroppedFiles: första GODKÄNDA filen väljs, inte första filen', () => {
  const res = selectDroppedFiles([f('a.exe'), f('b.pdf')], { accept: '.pdf' });
  assert.deepEqual(res.accepted.map((x) => x.name), ['b.pdf']);
  assert.equal(res.overflow, 0);
});

test('selectDroppedFiles: flera filer med tak', () => {
  const files = [f('1.pdf'), f('2.pdf'), f('3.pdf'), f('4.txt')];
  const all = selectDroppedFiles(files, { accept: '.pdf', multiple: true });
  assert.equal(all.accepted.length, 3);
  assert.equal(all.overflow, 0);
  const capped = selectDroppedFiles(files, { accept: '.pdf', multiple: true, maxFiles: 2 });
  assert.deepEqual(capped.accepted.map((x) => x.name), ['1.pdf', '2.pdf']);
  assert.equal(capped.overflow, 1);
  assert.deepEqual(capped.rejected, ['4.txt']);
});

test('selectDroppedFiles: inget accept tar emot allt', () => {
  const res = selectDroppedFiles([f('a.exe'), f('b')], { multiple: true });
  assert.equal(res.accepted.length, 2);
  assert.deepEqual(res.rejected, []);
});

test('describeAccept: läsbar lista utan dubbletter', () => {
  assert.equal(describeAccept('.pdf,.docx,application/pdf'), 'PDF, DOCX');
  assert.equal(describeAccept('image/*,video/*'), 'bilder, film');
  assert.equal(describeAccept('image/png,image/jpeg,image/webp'), 'PNG, JPG, WEBP');
  assert.equal(describeAccept('.png,.jpg,.jpeg,.webp'), 'PNG, JPG, WEBP');
  assert.equal(describeAccept(''), '');
});

test('dropMessage: inget meddelande när allt togs emot', () => {
  assert.equal(dropMessage({ accepted: [f('a.pdf')], rejected: [], overflow: 0 }), null);
});

test('dropMessage: namnger avvisade filer och tillåtna format', () => {
  const one = dropMessage({ accepted: [], rejected: ['a.exe'], overflow: 0 }, { accept: '.pdf,.docx' });
  assert.equal(one, '"a.exe" har ett format som inte går att ladda upp här. Tillåtna format: PDF, DOCX.');
  const many = dropMessage({ accepted: [f('x.pdf')], rejected: ['a', 'b', 'c'], overflow: 0 }, { accept: '.pdf' });
  assert.match(many ?? '', /^3 filer har format som inte går att ladda upp här\./);
});

test('dropMessage: säger när fler filer släpptes än ytan tar emot', () => {
  assert.equal(
    dropMessage({ accepted: [f('a.pdf')], rejected: [], overflow: 2 }),
    'Här går det att ladda upp en fil i taget — den första togs med.'
  );
  assert.match(
    dropMessage({ accepted: [f('a.pdf')], rejected: [], overflow: 3 }, { multiple: true }) ?? '',
    /^3 filer togs inte med/
  );
});

test('dropMessage: tom släppning', () => {
  assert.equal(dropMessage({ accepted: [], rejected: [], overflow: 0 }), 'Inga filer att ladda upp.');
});
