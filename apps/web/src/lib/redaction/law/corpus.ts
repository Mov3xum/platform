import 'server-only';
import type { LawDocument } from '@platform/shared';
import osl from './data/osl.json';
import osf from './data/osf.json';
import tf from './data/tf.json';

/**
 * Lagtexten som maskningsassistenten svarar ur (CLAUDE.md § 71.8): hela
 * offentlighets- och sekretesslagen, offentlighets- och sekretessförordningen
 * och 2 kap. tryckfrihetsförordningen, hämtade från riksdagens öppna data med
 * `apps/web/scripts/fetch-law.mjs`. Filerna bär källa, hämtdatum och "ändrad
 * t.o.m." — kör om skriptet när lagen har ändrats.
 */
export const LAW_CORPUS: LawDocument[] = [osl as LawDocument, tf as LawDocument, osf as LawDocument];

export function lawByKey(key: string): LawDocument | undefined {
  return LAW_CORPUS.find((d) => d.key === key);
}

/** "OSL t.o.m. SFS 2026:2141 · TF 2 kap. t.o.m. SFS 2026:1902 · …, hämtad 2026-12-14". */
export function lawVersionLine(): string {
  const parts = LAW_CORPUS.map((d) => `${d.shortName}${d.key === 'tf' ? ' 2 kap.' : ''} ${d.amendedThrough}`);
  return `${parts.join(' · ')} — hämtad ${LAW_CORPUS[0]?.fetchedAt ?? ''} från riksdagens öppna data`;
}
