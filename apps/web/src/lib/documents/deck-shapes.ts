import type { SlidePhotoMask } from './types';

// Former som foton visas genom och som mönster byggs av (§ 67). Ren modul:
// samma kontur ger PowerPoint-filen (custGeom), PDF-exporten (SVG-bana) och
// dokumentpanelen (SVG-klippbana), så bilden har samma form överallt.
// Enhetstestad i deck-shapes.test.ts.

/** M = flytta, L = linje, C = kubisk kurva (två styrpunkter + slutpunkt), Z = stäng. */
export type PathCmd =
  | ['M', number, number]
  | ['L', number, number]
  | ['C', number, number, number, number, number, number]
  | ['Z'];

// Krysset: konturen av "x" i Sora SemiBold (public/fonts), utlagd i
// sin egen ruta 0…1 med y nedåt (midjans små hack är utjämnade, så formen
// håller i stor skala). Fjorton raka kanter — byt punkterna här om
// organisationens symbol är en annan form.
const SYMBOL_POINTS: ReadonlyArray<readonly [number, number]> = [
  [0, 1],
  [0.314, 0.487],
  [0.0125, 0],
  [0.2826, 0],
  [0.4776, 0.3517],
  [0.5045, 0.3517],
  [0.6887, 0],
  [0.9428, 0],
  [0.663, 0.488],
  [1, 1],
  [0.7299, 1],
  [0.4991, 0.6225],
  [0.4723, 0.6225],
  [0.254, 1]
];

/** Symbolens bredd / höjd. */
export const SYMBOL_ASPECT = 559 / 543;

const KAPPA = 0.5523;

function symbolPath(w: number, h: number): PathCmd[] {
  // Passas in i rutan utan att förvrängas, mitt i.
  const sw = Math.min(w, h * SYMBOL_ASPECT);
  const sh = sw / SYMBOL_ASPECT;
  const ox = (w - sw) / 2;
  const oy = (h - sh) / 2;
  const out: PathCmd[] = SYMBOL_POINTS.map(([x, y], i) => [i === 0 ? 'M' : 'L', ox + x * sw, oy + y * sh] as PathCmd);
  out.push(['Z']);
  return out;
}

function archPath(w: number, h: number): PathCmd[] {
  const r = Math.min(w / 2, h);
  const k = r * KAPPA;
  return [
    ['M', 0, h],
    ['L', 0, r],
    ['C', 0, r - k, w / 2 - k, 0, w / 2, 0],
    ['C', w / 2 + k, 0, w, r - k, w, r],
    ['L', w, h],
    ['Z']
  ];
}

export function rectPath(w: number, h: number): PathCmd[] {
  return [['M', 0, 0], ['L', w, 0], ['L', w, h], ['L', 0, h], ['Z']];
}

function roundedPath(w: number, h: number): PathCmd[] {
  const r = Math.min(w, h) * 0.12;
  const k = r * KAPPA;
  return [
    ['M', r, 0],
    ['L', w - r, 0],
    ['C', w - r + k, 0, w, r - k, w, r],
    ['L', w, h - r],
    ['C', w, h - r + k, w - r + k, h, w - r, h],
    ['L', r, h],
    ['C', r - k, h, 0, h - r + k, 0, h - r],
    ['L', 0, r],
    ['C', 0, r - k, r - k, 0, r, 0],
    ['Z']
  ];
}

function circlePath(w: number, h: number): PathCmd[] {
  const r = Math.min(w, h) / 2;
  const cx = w / 2;
  const cy = h / 2;
  const k = r * KAPPA;
  return [
    ['M', cx, cy - r],
    ['C', cx + k, cy - r, cx + r, cy - k, cx + r, cy],
    ['C', cx + r, cy + k, cx + k, cy + r, cx, cy + r],
    ['C', cx - k, cy + r, cx - r, cy + k, cx - r, cy],
    ['C', cx - r, cy - k, cx - k, cy - r, cx, cy - r],
    ['Z']
  ];
}

/** Snedställd: en parallellogram som lutar åt höger. */
function slantPath(w: number, h: number): PathCmd[] {
  const d = w * 0.2;
  return [['M', d, 0], ['L', w, 0], ['L', w - d, h], ['L', 0, h], ['Z']];
}

/**
 * Formens kontur i en ruta w × h (valfri enhet, origo uppe till vänster).
 * `logo` är ingen bana — logotypen läggs över fotot som en bild
 * (logo-mask.ts) — och ger här hela rutan.
 */
export function maskPath(mask: SlidePhotoMask, w: number, h: number): PathCmd[] {
  if (mask === 'symbol') return symbolPath(w, h);
  if (mask === 'arch') return archPath(w, h);
  if (mask === 'rounded') return roundedPath(w, h);
  if (mask === 'circle') return circlePath(w, h);
  if (mask === 'slant') return slantPath(w, h);
  return rectPath(w, h);
}

export function translatePath(cmds: PathCmd[], dx: number, dy: number): PathCmd[] {
  return cmds.map((c) => {
    if (c[0] === 'Z') return c;
    if (c[0] === 'C') return ['C', c[1] + dx, c[2] + dy, c[3] + dx, c[4] + dy, c[5] + dx, c[6] + dy];
    return [c[0], c[1] + dx, c[2] + dy];
  });
}

function endpoint(c: PathCmd): [number, number] | null {
  if (c[0] === 'Z') return null;
  return c[0] === 'C' ? [c[5], c[6]] : [c[1], c[2]];
}

/** Dubbla ytan med tecken (positiv = medurs när y pekar nedåt), räknad på hörnpunkterna. */
export function pathArea(cmds: PathCmd[]): number {
  const pts = cmds.map(endpoint).filter((p): p is [number, number] => !!p);
  let a = 0;
  for (let i = 0; i < pts.length; i++) {
    const [x1, y1] = pts[i];
    const [x2, y2] = pts[(i + 1) % pts.length];
    a += x1 * y2 - x2 * y1;
  }
  return a;
}

/** Samma kontur ritad åt andra hållet (en sluten delbana: M … Z). */
export function reversePath(cmds: PathCmd[]): PathCmd[] {
  const segs = cmds.filter((c) => c[0] !== 'Z');
  if (!segs.length) return [];
  const pts = segs.map((c) => endpoint(c) as [number, number]);
  const out: PathCmd[] = [['M', pts[pts.length - 1][0], pts[pts.length - 1][1]]];
  for (let i = segs.length - 1; i >= 1; i--) {
    const c = segs[i];
    const [px, py] = pts[i - 1];
    if (c[0] === 'C') out.push(['C', c[3], c[4], c[1], c[2], px, py]);
    else out.push(['L', px, py]);
  }
  out.push(['Z']);
  return out;
}

/**
 * En ram w × h med formen som hål, `bleed` bredare än rutan åt alla håll.
 * Läggs i bakgrundens färg ovanpå ett foto — då syns fotot bara genom formen.
 * Hålet ritas åt motsatt håll mot ramen, så det blir ett hål oavsett vilken
 * fyllnadsregel programmet som visar filen använder.
 */
export function framePath(mask: SlidePhotoMask, w: number, h: number, bleed = 0): PathCmd[] {
  const outer = rectPath(w + bleed * 2, h + bleed * 2);
  let inner = translatePath(maskPath(mask, w, h), bleed, bleed);
  if (Math.sign(pathArea(inner)) === Math.sign(pathArea(outer))) inner = reversePath(inner);
  return [...outer, ...inner];
}

const n = (v: number) => String(Math.round(v * 1000) / 1000);

/** Banan som SVG (`d`), skalad med `scale`. */
export function svgPath(cmds: PathCmd[], scale = 1): string {
  return cmds
    .map((c) => (c[0] === 'Z' ? 'Z' : `${c[0]} ${c.slice(1).map((v) => n((v as number) * scale)).join(' ')}`))
    .join(' ');
}

export type DeckPoint =
  | { x: number; y: number; moveTo?: boolean }
  | { x: number; y: number; curve: { type: 'cubic'; x1: number; y1: number; x2: number; y2: number } }
  | { close: true };

/** Banan som pptxgenjs-punkter (custGeom). */
export function deckPoints(cmds: PathCmd[]): DeckPoint[] {
  return cmds.map((c): DeckPoint => {
    if (c[0] === 'Z') return { close: true };
    if (c[0] === 'C') return { x: c[5], y: c[6], curve: { type: 'cubic', x1: c[1], y1: c[2], x2: c[3], y2: c[4] } };
    return c[0] === 'M' ? { x: c[1], y: c[2], moveTo: true } : { x: c[1], y: c[2] };
  });
}

/** pptxgenjs-punkter tillbaka till en SVG-bana (PDF-ritaren får samma anrop som PowerPoint). */
export function pointsToSvgPath(points: ReadonlyArray<Record<string, unknown>>, scale = 1): string {
  const out: string[] = [];
  points.forEach((p, i) => {
    if ('close' in p) {
      out.push('Z');
      return;
    }
    const x = Number(p.x) * scale;
    const y = Number(p.y) * scale;
    const curve = p.curve as { type?: string; x1?: number; y1?: number; x2?: number; y2?: number } | undefined;
    if (curve?.type === 'cubic') {
      out.push(`C ${n(Number(curve.x1) * scale)} ${n(Number(curve.y1) * scale)} ${n(Number(curve.x2) * scale)} ${n(Number(curve.y2) * scale)} ${n(x)} ${n(y)}`);
    } else if (!curve) {
      out.push(`${p.moveTo || i === 0 ? 'M' : 'L'} ${n(x)} ${n(y)}`);
    }
  });
  return out.join(' ');
}
