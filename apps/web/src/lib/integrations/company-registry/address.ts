/**
 * Bolagets adress ur bolagsregistret — REN modul (typ + små hjälpare), delas
 * av normaliserarna, bedömningens underlag, PDF:en och klientvyerna.
 *
 * Gäller JURIDISKA personers registrerade adress (publik registeruppgift).
 * En enskild firmas adress är innehavarens hemadress och läses aldrig in
 * (normaliserarna och handler-fabriken släpper den när org-nr är ett
 * personnummer). Fysiska personers adress — verklig huvudman, ägare — läses
 * aldrig, oavsett bolagsform (CLAUDE.md § 11.8).
 */

export interface RegistryAddress {
  /** c/o-rad när registret har en. */
  co?: string;
  /** Gatuadress eller box. */
  street?: string;
  /** Postnummer, svenskt format "803 20" när det går att tolka. */
  postalCode?: string;
  /** Postort. */
  city?: string;
}

const MAX_LINE = 120;

function line(v: unknown, max = MAX_LINE): string | undefined {
  if (typeof v !== 'string' && typeof v !== 'number') return undefined;
  const s = String(v)
    // Styrtecken och radbrytningar blir mellanslag — adressen visas på en rad.
    .replace(/[\u0000-\u001f\u007f]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!s) return undefined;
  return s.length > max ? s.slice(0, max).trim() : s;
}

/** "80320" / "803 20" / "SE-80320" → "803 20". Annat format lämnas som det är (kapat). */
export function formatPostalCode(v: unknown): string | undefined {
  const s = line(v, 16);
  if (!s) return undefined;
  const digits = s.replace(/^SE[-\s]?/i, '').replace(/\s/g, '');
  if (/^\d{5}$/.test(digits)) return `${digits.slice(0, 3)} ${digits.slice(3)}`;
  return s;
}

/**
 * Registren skriver postorten i versaler ("GÄVLE"). En ort helt i versaler
 * görs om till versal begynnelsebokstav per ord; blandad skrivning rörs inte.
 */
export function tidyCity(v: unknown): string | undefined {
  const s = line(v, 80);
  if (!s) return undefined;
  if (s !== s.toLocaleUpperCase('sv-SE') || s === s.toLocaleLowerCase('sv-SE')) return s;
  return s
    .toLocaleLowerCase('sv-SE')
    .replace(/(^|[\s-])(\p{L})/gu, (_m, sep: string, ch: string) => `${sep}${ch.toLocaleUpperCase('sv-SE')}`);
}

/** c/o-raden utan eget "c/o"-prefix (visningen lägger till det). */
function tidyCo(v: unknown): string | undefined {
  const s = line(v);
  if (!s) return undefined;
  const stripped = s.replace(/^c\s*\/\s*o\b[\s:.]*/i, '').trim();
  return stripped || undefined;
}

/**
 * Tvättar en adress ur valfri källa (leverantörens svar, underlag från
 * klienten, bolagskortet). Returnerar `undefined` när varken gatuadress
 * eller postnummer finns — en ensam postort är ingen adress (den står redan
 * som kommun).
 */
export function cleanRegistryAddress(raw: unknown): RegistryAddress | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const o = raw as Record<string, unknown>;
  const street = line(o.street);
  const postalCode = formatPostalCode(o.postalCode);
  if (!street && !postalCode) return undefined;
  const out: RegistryAddress = {};
  const co = tidyCo(o.co);
  if (co) out.co = co;
  if (street) out.street = street;
  if (postalCode) out.postalCode = postalCode;
  const city = tidyCity(o.city);
  if (city) out.city = city;
  return out;
}

/** "c/o Exempel AB, Storgatan 1, 803 20 Gävle" — en rad för visning. */
export function formatRegistryAddress(a: RegistryAddress | undefined | null): string {
  if (!a) return '';
  const place = [a.postalCode, a.city].filter(Boolean).join(' ');
  return [a.co ? `c/o ${a.co}` : '', a.street ?? '', place].filter(Boolean).join(', ');
}

/** Samma adress, oavsett skiftläge och blanksteg (besöksadress = postadress visas en gång). */
export function sameRegistryAddress(a: RegistryAddress | undefined | null, b: RegistryAddress | undefined | null): boolean {
  if (!a || !b) return false;
  const key = (x: RegistryAddress) =>
    [x.street, x.postalCode, x.city]
      .map((s) => (s ?? '').toLocaleLowerCase('sv-SE').replace(/\s+/g, ''))
      .join('|');
  return key(a) === key(b);
}

/**
 * Raderna som visas för ett bolag: postadressen, och besöksadressen bara när
 * den skiljer sig. Tom lista = ingen adress känd.
 */
export function registryAddressLines(
  postal: RegistryAddress | undefined | null,
  visiting: RegistryAddress | undefined | null
): Array<{ label: string; text: string }> {
  const out: Array<{ label: string; text: string }> = [];
  const p = formatRegistryAddress(postal);
  const v = formatRegistryAddress(visiting);
  if (p && v && !sameRegistryAddress(postal, visiting)) {
    out.push({ label: 'Postadress', text: p }, { label: 'Besöksadress', text: v });
  } else if (p) {
    out.push({ label: 'Adress', text: p });
  } else if (v) {
    out.push({ label: 'Besöksadress', text: v });
  }
  return out;
}
