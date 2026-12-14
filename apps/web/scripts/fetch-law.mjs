// Hämtar lagtexten som maskningsassistenten svarar ur (CLAUDE.md § 71.8) från
// riksdagens öppna data och skriver den som struktur (kapitel + paragrafer)
// till apps/web/src/lib/redaction/law/data/*.json.
//
//   node --experimental-strip-types apps/web/scripts/fetch-law.mjs
//   node --experimental-strip-types apps/web/scripts/fetch-law.mjs --from <mapp med osl.text, osf.text, tf.text>
//
// Kör om skriptet när lagen har ändrats och checka in resultatet. Skriptet
// avbryter om tolkningen ser fel ut (för få kapitel eller paragrafer), så en
// ändrad uppställning hos källan aldrig ger en halv lagtext.
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseSfsText } from '../../../packages/shared/src/sfs-law.ts';

const here = dirname(fileURLToPath(import.meta.url));
const outDir = join(here, '..', 'src', 'lib', 'redaction', 'law', 'data');
const fromIdx = process.argv.indexOf('--from');
const fromDir = fromIdx > 0 ? process.argv[fromIdx + 1] : null;

const LAWS = [
  { key: 'osl', shortName: 'OSL', sfs: '2009-400', minChapters: 44, minSections: 600 },
  { key: 'osf', shortName: 'OSF', sfs: '2009-641', minChapters: 0, minSections: 10 },
  // Tryckfrihetsförordningen: bara 2 kap. (allmänna handlingars offentlighet).
  { key: 'tf', shortName: 'TF', sfs: '1949-105', only: ['2'], minChapters: 1, minSections: 15 }
];

const fetchedAt = new Date().toISOString().slice(0, 10);
for (const law of LAWS) {
  const url = `https://data.riksdagen.se/dokument/sfs-${law.sfs}.text`;
  let raw;
  if (fromDir) {
    raw = readFileSync(join(fromDir, `${law.key}.text`), 'utf8');
  } else {
    const res = await fetch(url, { signal: AbortSignal.timeout(60_000) });
    if (!res.ok) throw new Error(`${law.key}: ${url} svarade ${res.status}`);
    raw = await res.text();
  }
  const doc = parseSfsText(raw, { key: law.key, shortName: law.shortName, sourceUrl: url, fetchedAt, only: law.only });
  if (doc.chapters.length < law.minChapters || doc.sections.length < law.minSections || !doc.amendedThrough) {
    throw new Error(
      `${law.key}: tolkningen ser fel ut (${doc.chapters.length} kapitel, ${doc.sections.length} paragrafer, "${doc.amendedThrough}").`
    );
  }
  writeFileSync(join(outDir, `${law.key}.json`), `${JSON.stringify(doc)}\n`);
  console.log(`${law.shortName}: ${doc.chapters.length} kapitel, ${doc.sections.length} paragrafer, ${doc.amendedThrough}`);
}
