// Rena layout-hjälpare för presentationsrenderaren (ingen IO, inga
// pptxgenjs-beroenden) — enhetstestade i deck-layout.test.ts.

/**
 * Uppskattat antal rader för en text i en ruta. `factor` = genomsnittlig
 * teckenbredd i em (Sora fet ≈ 0.56, Nunito Sans ≈ 0.5). Används för att
 * placera rubrik/underrubrik och skala ned text innan den svämmar över —
 * en uppskattning, inte en mätning; marginalen ligger i layouten.
 */
export function estimateLines(text: string, widthIn: number, fontPt: number, factor = 0.5): number {
  const perLine = Math.max(8, Math.floor((widthIn * 72) / (fontPt * factor)));
  let lines = 0;
  for (const para of String(text ?? '').split(/\n/)) {
    let cur = 0;
    let n = 1;
    for (const word of para.split(/\s+/).filter(Boolean)) {
      const len = word.length;
      if (cur === 0) cur = len;
      else if (cur + 1 + len <= perLine) cur += 1 + len;
      else {
        n += 1;
        cur = len;
      }
      // Ett ord längre än raden bryts över flera rader.
      while (cur > perLine) {
        n += 1;
        cur -= perLine;
      }
    }
    lines += n;
  }
  return Math.max(1, lines);
}

/**
 * Delar ett nyckeltal i siffra och enhet så att enheten kan sättas mindre:
 * "83,8 Mkr" → { number: "83,8", suffix: "Mkr" }, "12 %" → { "12", "%" }.
 * Värden som inte börjar med en siffra lämnas hela ("Fas 3", "Q4").
 */
export function splitKpiValue(value: string): { number: string; suffix: string } {
  const v = String(value ?? '').trim();
  const m = v.match(/^([-+−]?\s?[\d][\d\s.,  ]*)(?:\s*(.{1,12}))?$/u);
  if (!m) return { number: v, suffix: '' };
  return { number: m[1].trim(), suffix: (m[2] ?? '').trim() };
}

/**
 * Talformat för diagrametiketter (Office-formatkod): heltal eller en
 * decimal, med enhet som suffix. Visas enligt mottagarens språkinställning
 * (svensk Office ger decimalkomma). Procent tolkas som redan uttryckt i
 * procent (45 → "45 %"), inte som andel.
 */
export function chartNumberFormat(decimals: 0 | 1 | number, unit?: string): string {
  const base = decimals > 0 ? '#,##0.0' : '#,##0';
  const u = String(unit ?? '').replace(/["\\]/g, '').trim();
  return u ? `${base}" ${u}"` : base;
}

/** Svenskt talformat för text vi ritar själva ("56,6", "1 240"). */
export function formatChartValue(v: number, decimals: number): string {
  if (!Number.isFinite(v)) return '–';
  return v.toLocaleString('sv-SE', { minimumFractionDigits: decimals, maximumFractionDigits: decimals });
}

/**
 * Passar in en logotyp på en plats ritad för en liggande ordbild. `slotH` är
 * platsens höjd och `slotRatio` dess bredd/höjd. En bred logotyp behåller
 * höjden (men blir aldrig mer än 35 % bredare än platsen); en kompakt
 * logotyp (symbol, kvadrat) får växa på höjden så att den syns lika tydligt.
 * `dy` flyttar logotypen så att den står centrerad på platsens mittlinje.
 */
export function fitLogo(
  logo: { width: number; height: number },
  slotH: number,
  slotRatio: number
): { w: number; h: number; dy: number } {
  const r = logo.width > 0 && logo.height > 0 ? logo.width / logo.height : slotRatio;
  const maxW = slotH * slotRatio * 1.35;
  let h = slotH * Math.min(1.7, Math.max(1, Math.sqrt(slotRatio / r)));
  let w = h * r;
  if (w > maxW) {
    w = maxW;
    h = w / r;
  }
  return { w, h, dy: (slotH - h) / 2 };
}
