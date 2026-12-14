import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const publicDir = join(here, '..', '..', '..', 'public', 'pdfjs');
const require = createRequire(import.meta.url);

test('pdf.js och arbetartråden i public/ är legacy-bygget ur installerad pdfjs-dist', () => {
  for (const name of ['pdf.min.mjs', 'pdf.worker.min.mjs']) {
    const installed = readFileSync(require.resolve(`pdfjs-dist/legacy/build/${name}`));
    const copied = readFileSync(join(publicDir, name));
    assert.equal(
      copied.equals(installed),
      true,
      `public/pdfjs/${name} matchar inte pdfjs-dist — kopiera om filen när paketet uppdateras.`
    );
  }
});

test('standardtypsnitten finns i public/', () => {
  for (const name of ['LiberationSans-Regular.ttf', 'FoxitSerif.pfb', 'FoxitFixed.pfb', 'FoxitSymbol.pfb']) {
    assert.equal(existsSync(join(publicDir, 'standard_fonts', name)), true, name);
  }
});
