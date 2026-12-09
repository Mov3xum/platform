import type { DocumentSpec } from './types';
import { getTemplate } from './templates';

// Vilka dokument som får foton ur bildbanken (§ 62.5). Ren modul — delas av
// lagringen (store.server.ts) och testas för sig.
//
// Regeln (beslut 2026-12-09): chatten lägger INTE ett foto på varje dokument.
// - Presentationer får foton (omslag, sektioner, citat, avslut).
// - Word/PDF får ett omslagsfoto bara när dokumentet hör till Kommunikation:
//   mallen är en av Kommunikationsportalens utåtriktade mallar, chatten körs
//   med en av portalens agenter, eller användaren själv valt foton.
// - Kalkylblad och brev får aldrig foton.
// Övriga rapporter, PM och underlag får omslaget utan foto.

export interface DocumentPhotoContext {
  /** Mallen dokumentet skapades från (`template` i generate_document). */
  template?: string;
  /** Chatten körs med en av Kommunikationsportalens agenter (`comm_*`). */
  commAgent?: boolean;
  /** Användaren har valt foton uttryckligen (`photo_ids`). */
  explicit?: boolean;
}

/** Hur många foton dokumentets FORMAT har plats för (0 = formatet har inga foton). */
export function documentPhotoCapacity(spec: Pick<DocumentSpec, 'kind' | 'letter'>): number {
  if (spec.kind === 'xlsx' || spec.letter) return 0;
  return spec.kind === 'pptx' ? 4 : 1;
}

/** Hur många foton ett NYTT dokument ska få ur bildbanken. */
export function documentPhotoSlots(
  spec: Pick<DocumentSpec, 'kind' | 'letter'>,
  ctx: DocumentPhotoContext = {}
): number {
  const capacity = documentPhotoCapacity(spec);
  if (capacity === 0 || spec.kind === 'pptx') return capacity;
  if (ctx.explicit || ctx.commAgent) return capacity;
  return getTemplate(ctx.template)?.coverPhoto ? capacity : 0;
}

/** Nyckeln för en av Kommunikationsportalens agenter (`tools.key`, § 62.2). */
export function isCommAgentKey(key: unknown): boolean {
  return typeof key === 'string' && key.startsWith('comm_');
}
