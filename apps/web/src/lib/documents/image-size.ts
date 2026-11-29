// Läser bildmått ur JPEG-/PNG-huvuden utan beroenden (ren modul, testad i
// deck-layout.test.ts). Används för att beskära foton till "cover" i
// presentationer och PDF:er utan att förvränga dem.

export interface ImageInfo {
  type: 'jpeg' | 'png';
  width: number;
  height: number;
}

export function readImageInfo(buf: Uint8Array): ImageInfo | null {
  if (buf.length < 24) return null;
  // PNG: signatur + IHDR (bredd/höjd big-endian på offset 16/20).
  if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) {
    const w = (buf[16] << 24) | (buf[17] << 16) | (buf[18] << 8) | buf[19];
    const h = (buf[20] << 24) | (buf[21] << 16) | (buf[22] << 8) | buf[23];
    return w > 0 && h > 0 ? { type: 'png', width: w >>> 0, height: h >>> 0 } : null;
  }
  // JPEG: leta upp en SOF-markör (C0–CF utom C4/C8/CC).
  if (buf[0] === 0xff && buf[1] === 0xd8) {
    let i = 2;
    while (i + 9 < buf.length) {
      if (buf[i] !== 0xff) {
        i++;
        continue;
      }
      const marker = buf[i + 1];
      if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
        i += 2;
        continue;
      }
      const len = (buf[i + 2] << 8) | buf[i + 3];
      if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
        const h = (buf[i + 5] << 8) | buf[i + 6];
        const w = (buf[i + 7] << 8) | buf[i + 8];
        return w > 0 && h > 0 ? { type: 'jpeg', width: w, height: h } : null;
      }
      if (len < 2) return null;
      i += 2 + len;
    }
  }
  return null;
}

/**
 * Beskärning så att en bild fyller en ruta utan förvrängning ("cover"):
 * andelar 0–1 att skära bort på respektive kant.
 */
export function coverCrop(img: { width: number; height: number }, boxW: number, boxH: number): { l: number; r: number; t: number; b: number } {
  const imgRatio = img.width / img.height;
  const boxRatio = boxW / boxH;
  if (imgRatio > boxRatio) {
    const keep = boxRatio / imgRatio;
    const cut = (1 - keep) / 2;
    return { l: cut, r: cut, t: 0, b: 0 };
  }
  const keep = imgRatio / boxRatio;
  // Behåll lite mer av överkanten — ansikten sitter oftast i övre delen.
  const cut = 1 - keep;
  return { l: 0, r: 0, t: cut * 0.35, b: cut * 0.65 };
}
