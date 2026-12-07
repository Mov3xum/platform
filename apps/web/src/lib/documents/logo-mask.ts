import UPNGModule from '@pdf-lib/upng';
import type { DocumentLogo } from './types';
import { rgb01 } from './brand';

// Logotypen som form över ett foto (§ 67). Fotot rörs inte: i stället byggs en
// PNG i bakgrundens färg där logotypen är ett genomskinligt hål, och den läggs
// ovanpå fotot — då syns fotot bara genom logotypen. Det kräver bara att
// logotypens PNG läses (dess genomskinlighet), aldrig att fotot avkodas.
// Ren JS (@pdf-lib/upng, samma bibliotek som pdf-lib redan använder).

// Paketet är CommonJS: beroende på vem som laddar det ligger biblioteket
// direkt på importen eller under `default`.
const UPNG = ((UPNGModule as unknown as { default?: typeof UPNGModule }).default ?? UPNGModule) as typeof UPNGModule;

export interface LogoFrame {
  data: Buffer;
  width: number;
  height: number;
}

/**
 * Ram i färgen `bgHex` (med eller utan #) med logotypen som hål, i en ruta med
 * proportionerna boxW : boxH. Logotypen passas in utan att förvrängas, mitt i.
 * null = logotypen saknar genomskinlighet (t.ex. en JPEG) eller kunde inte
 * läsas — då finns ingen form att visa fotot genom.
 */
export function logoFramePng(logo: DocumentLogo, boxW: number, boxH: number, bgHex: string, px = 900): LogoFrame | null {
  if (logo.type !== 'png' || !(boxW > 0) || !(boxH > 0)) return null;
  let src: Uint8Array;
  let sw: number;
  let sh: number;
  try {
    const img = UPNG.decode(logo.data.buffer.slice(logo.data.byteOffset, logo.data.byteOffset + logo.data.byteLength) as ArrayBuffer);
    const frames = UPNG.toRGBA8(img);
    if (!frames.length) return null;
    src = new Uint8Array(frames[0]);
    sw = img.width;
    sh = img.height;
  } catch {
    return null;
  }
  if (!sw || !sh || src.length < sw * sh * 4) return null;

  const W = boxW >= boxH ? px : Math.max(1, Math.round((px * boxW) / boxH));
  const H = boxW >= boxH ? Math.max(1, Math.round((px * boxH) / boxW)) : px;
  const scale = Math.min(W / sw, H / sh);
  const lw = sw * scale;
  const lh = sh * scale;
  const ox = (W - lw) / 2;
  const oy = (H - lh) / 2;
  const { r, g, b } = rgb01(`#${bgHex.replace(/^#/, '')}`);
  const R = Math.round(r * 255);
  const G = Math.round(g * 255);
  const B = Math.round(b * 255);
  const out = new Uint8Array(W * H * 4);
  // Medelvärde över källans pixlar per målpixel (logotypen skalas oftast ned).
  const step = Math.max(1, 1 / scale);
  let seen = false;
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      let a = 0;
      const fx = (x - ox) / scale;
      const fy = (y - oy) / scale;
      if (fx > -step && fy > -step && fx < sw && fy < sh) {
        const x0 = Math.max(0, Math.floor(fx));
        const y0 = Math.max(0, Math.floor(fy));
        const x1 = Math.min(sw, Math.max(x0 + 1, Math.ceil(fx + step)));
        const y1 = Math.min(sh, Math.max(y0 + 1, Math.ceil(fy + step)));
        let sum = 0;
        let n = 0;
        // Glesa prov räcker för en jämn kant och håller loopen kort för stora logotyper.
        const sx = Math.max(1, Math.floor((x1 - x0) / 3));
        const sy = Math.max(1, Math.floor((y1 - y0) / 3));
        for (let yy = y0; yy < y1; yy += sy) {
          for (let xx = x0; xx < x1; xx += sx) {
            sum += src[(yy * sw + xx) * 4 + 3];
            n += 1;
          }
        }
        a = n ? sum / n : 0;
      }
      if (a > 8) seen = true;
      const i = (y * W + x) * 4;
      out[i] = R;
      out[i + 1] = G;
      out[i + 2] = B;
      out[i + 3] = 255 - Math.round(a);
    }
  }
  // En logotyp utan genomskinlig bakgrund fyller hela sin ruta — ingen form.
  if (!seen) return null;
  const opaque = logoIsOpaque(src);
  if (opaque) return null;
  return { data: Buffer.from(UPNG.encode([out.buffer as ArrayBuffer], W, H, 0)), width: W, height: H };
}

function logoIsOpaque(rgba: Uint8Array): boolean {
  for (let i = 3; i < rgba.length; i += 4 * 7) if (rgba[i] < 250) return false;
  return true;
}
