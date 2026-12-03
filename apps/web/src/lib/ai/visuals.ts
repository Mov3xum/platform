import 'server-only';
import { randomUUID } from 'node:crypto';
import type { InlineVisualRef } from '@platform/shared';
import type { ChartSpec, KpiSpec } from '@/lib/documents/types';
import { buildInlineVisualSvg } from './visual-svg';

// Inline-visualiseringar för chatten: agenten levererar ett TYPAT spec
// (diagram och/eller nyckeltal) och servern renderar deterministiskt en stor
// SVG i Movexums formspråk — samma princip som dokumentgenereringen (§ 17.3):
// modellen skriver aldrig bildformatet och kan inte hallucinera pixlar, bara
// spegla data den redan hämtat via verktygen. Själva bilden byggs av den rena
// `visual-svg.ts` (samma diagramrenderare som dokumenten). SVG:n visas i full
// bredd i chatten och rastreras klient-side till PNG/JPEG vid nedladdning;
// klienten bäddar in Sora och Nunito Sans (`lib/svg-fonts.ts`). EU-suveränt:
// ren Node-rendering, inga externa anrop. All text escapas.

export interface InlineVisualInput {
  title?: string;
  subtitle?: string;
  chart?: ChartSpec;
  kpis?: KpiSpec[];
}

export function renderInlineVisual(input: InlineVisualInput): InlineVisualRef {
  const built = buildInlineVisualSvg(input);
  return {
    id: randomUUID(),
    kind: input.chart ? 'chart' : 'stats',
    title: built.title || undefined,
    svg: built.svg,
    width: built.width,
    height: built.height
  };
}
