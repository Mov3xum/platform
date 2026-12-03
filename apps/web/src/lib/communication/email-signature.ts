import { movexumPalette, normalizeWebsite } from '@platform/shared';
import { escapeHtml } from '../safe-html';

// E-postsignatur i Movexums format (CLAUDE.md § 62.9) — REN modul, ingen IO.
//
// Signaturen byggs deterministiskt ur användarens egna uppgifter: samma
// uppställning för alla, ingen AI. HTML:en är tabellbaserad med inline-stilar
// (det mejlklienter förstår) och varje värde escapas; länkar släpps bara
// igenom som tel:, mailto: eller http(s). Färgerna kommer ur paletten
// (tokens.ts) — hex krävs i mejl. Typsnittet anges som Nunito Sans med
// systemtypsnitt som reserv, eftersom mottagarens mejlprogram inte laddar
// webbfonter (samma avvägning som i kampanjmejlen, § 55.3).

export type SignatureLang = 'sv' | 'en';
export type SignatureVariant = 'full' | 'short';

export interface SignatureInput {
  name: string;
  title: string;
  organization: string;
  phone: string;
  email: string;
  website: string;
  linkedin: string;
  booking: string;
}

export interface SignatureFields extends SignatureInput {
  /** Webbadressen som länk (https://…), tom om ingen angetts. */
  websiteHref: string;
  /** Telefonnumret som tel:-länk (siffror och ev. +), tom om inget angetts. */
  phoneHref: string;
}

export const SIGNATURE_DEFAULT_WEBSITE = 'movexum.se';
export const SIGNATURE_LIMITS = { name: 80, title: 80, organization: 80, phone: 30 } as const;

const LABELS: Record<SignatureLang, { booking: string; linkedin: string }> = {
  sv: { booking: 'Boka möte', linkedin: 'LinkedIn' },
  en: { booking: 'Book a meeting', linkedin: 'LinkedIn' }
};

const EMAIL_RE = /^[^\s@<>"']+@[^\s@<>"']+\.[^\s@<>"']{2,}$/;

function line(v: unknown, max: number): string {
  return String(v ?? '')
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max);
}

/** "https://www.movexum.se/" → "movexum.se" (det som visas i signaturen). */
export function displayUrl(href: string): string {
  return href
    .replace(/^https?:\/\//i, '')
    .replace(/^www\./i, '')
    .replace(/\/+$/, '');
}

export interface SignatureValidation {
  fields: SignatureFields;
  /** Fel per fält (svenska) — tomt objekt när signaturen kan byggas. */
  errors: Partial<Record<keyof SignatureInput, string>>;
}

/**
 * Tvättar och validerar uppgifterna. Namn krävs; övriga fält är valfria men
 * måste vara giltiga när de fyllts i. Ett ogiltigt fält töms i `fields` (det
 * hamnar aldrig i signaturen) och får ett fel.
 */
export function cleanSignatureInput(raw: Partial<SignatureInput>): SignatureValidation {
  const errors: SignatureValidation['errors'] = {};
  const name = line(raw.name, SIGNATURE_LIMITS.name);
  if (!name) errors.name = 'Skriv ditt namn.';

  const phoneRaw = line(raw.phone, SIGNATURE_LIMITS.phone);
  let phone = '';
  let phoneHref = '';
  if (phoneRaw) {
    const digits = phoneRaw.replace(/[^\d+]/g, '');
    if (!/^[+\d][\d\s()-]*$/.test(phoneRaw) || digits.replace(/\+/g, '').length < 6) {
      errors.phone = 'Telefonnumret får bara innehålla siffror, mellanslag, bindestreck och +.';
    } else {
      phone = phoneRaw;
      phoneHref = `tel:${digits.startsWith('+') ? '+' : ''}${digits.replace(/\+/g, '')}`;
    }
  }

  const emailRaw = line(raw.email, 120);
  let email = '';
  if (emailRaw) {
    if (EMAIL_RE.test(emailRaw)) email = emailRaw;
    else errors.email = 'E-postadressen ser inte rätt ut.';
  }

  const url = (v: unknown, key: 'website' | 'linkedin' | 'booking', what: string): string => {
    const t = line(v, 300);
    if (!t) return '';
    const href = normalizeWebsite(t);
    if (!href) {
      errors[key] = `${what} ser inte ut som en webbadress.`;
      return '';
    }
    return href;
  };
  const websiteHref = url(raw.website, 'website', 'Webbadressen');
  const linkedin = url(raw.linkedin, 'linkedin', 'LinkedIn-länken');
  const booking = url(raw.booking, 'booking', 'Bokningslänken');

  return {
    fields: {
      name,
      title: line(raw.title, SIGNATURE_LIMITS.title),
      organization: line(raw.organization, SIGNATURE_LIMITS.organization),
      phone,
      phoneHref,
      email,
      website: websiteHref ? displayUrl(websiteHref) : '',
      websiteHref,
      linkedin,
      booking
    },
    errors
  };
}

const INK = movexumPalette.svart;
const SOFT = '#3f3f46';
const LINK = movexumPalette.djupbla;
const FONT = "'Nunito Sans',Arial,Helvetica,sans-serif";

function row(html: string, style = ''): string {
  return `<tr><td style="padding:0;${style}">${html}</td></tr>`;
}

function link(href: string, text: string, color: string, underline: boolean): string {
  return `<a href="${escapeHtml(href)}" style="color:${color};text-decoration:${underline ? 'underline' : 'none'};">${escapeHtml(text)}</a>`;
}

export interface SignatureRenderOptions {
  variant: SignatureVariant;
  lang?: SignatureLang;
  /**
   * Logotypen som bildkälla (data-URL eller absolut https-adress). Bara i den
   * fullständiga varianten. Utelämnas den byggs signaturen utan logotyp.
   */
  logoSrc?: string;
  /** Logotypens mått i signaturen (bildpunkter). Standard 112 × 26. */
  logoWidth?: number;
  logoHeight?: number;
}

/** Bara data:image/png|jpeg eller https — aldrig annat som bildkälla. */
function safeLogoSrc(src: string | undefined): string {
  if (!src) return '';
  if (/^data:image\/(png|jpeg);base64,[A-Za-z0-9+/=]+$/.test(src)) return src;
  if (/^https:\/\/[^\s"'<>]+$/.test(src)) return src;
  return '';
}

/**
 * Signaturen som HTML att klistra in i mejlprogrammet.
 * Fullständig: namn, titel, organisation, telefon, e-post, webb + ev. länkar
 * och logotyp. Kort (för svar): namn, titel och organisation, telefon.
 */
export function buildSignatureHtml(f: SignatureFields, opts: SignatureRenderOptions): string {
  const labels = LABELS[opts.lang ?? 'sv'];
  const rows: string[] = [];
  rows.push(row(escapeHtml(f.name), `font-size:11.5pt;font-weight:700;color:${INK};padding-bottom:1px;`));

  if (opts.variant === 'short') {
    const who = [f.title, f.organization].filter(Boolean).join(', ');
    if (who) rows.push(row(escapeHtml(who), `color:${SOFT};`));
    if (f.phone) rows.push(row(link(f.phoneHref, f.phone, INK, false)));
  } else {
    if (f.title) rows.push(row(escapeHtml(f.title), `color:${SOFT};`));
    if (f.organization) rows.push(row(escapeHtml(f.organization), `color:${SOFT};`));
    const contact: string[] = [];
    if (f.phone) contact.push(row(link(f.phoneHref, f.phone, INK, false)));
    if (f.email) contact.push(row(link(`mailto:${f.email}`, f.email, INK, false)));
    const links: string[] = [];
    if (f.websiteHref) links.push(link(f.websiteHref, f.website, LINK, true));
    if (f.linkedin) links.push(link(f.linkedin, labels.linkedin, LINK, true));
    if (f.booking) links.push(link(f.booking, labels.booking, LINK, true));
    if (links.length) contact.push(row(links.join(`<span style="color:${SOFT};">&nbsp;&nbsp;·&nbsp;&nbsp;</span>`)));
    if (contact.length) {
      // Luft mellan vem-raderna och kontaktraderna.
      contact[0] = contact[0].replace('padding:0;', 'padding:10px 0 0 0;');
      rows.push(...contact);
    }
    const logo = safeLogoSrc(opts.logoSrc);
    if (logo) {
      // Organisationens logotyp (§ 66) — måtten följer bildens proportioner.
      const px = (v: number | undefined, fallback: number) =>
        typeof v === 'number' && Number.isFinite(v) ? Math.min(400, Math.max(8, Math.round(v))) : fallback;
      const w = px(opts.logoWidth, 112);
      const h = px(opts.logoHeight, 26);
      const alt = escapeHtml(f.organization || 'Logotyp');
      rows.push(
        `<tr><td style="padding:16px 0 0 0;"><img src="${logo}" width="${w}" height="${h}" alt="${alt}" style="display:block;border:0;outline:none;width:${w}px;height:${h}px;"></td></tr>`
      );
    }
  }

  return (
    `<table cellpadding="0" cellspacing="0" border="0" role="presentation" style="border-collapse:collapse;font-family:${FONT};font-size:10.5pt;line-height:1.45;color:${INK};">` +
    rows.join('') +
    '</table>'
  );
}

/** Signaturen som ren text (en uppgift per rad). */
export function buildSignatureText(f: SignatureFields, opts: { variant: SignatureVariant; lang?: SignatureLang }): string {
  const labels = LABELS[opts.lang ?? 'sv'];
  if (opts.variant === 'short') {
    return [f.name, [f.title, f.organization].filter(Boolean).join(', '), f.phone].filter(Boolean).join('\n');
  }
  return [
    f.name,
    f.title,
    f.organization,
    f.phone,
    f.email,
    f.website,
    f.linkedin ? `${labels.linkedin}: ${f.linkedin}` : '',
    f.booking ? `${labels.booking}: ${f.booking}` : ''
  ]
    .filter(Boolean)
    .join('\n');
}

/** Fristående HTML-fil (för Outlooks signaturmapp eller att öppna och kopiera ur). */
export function signatureDocument(html: string, lang: SignatureLang = 'sv'): string {
  return `<!DOCTYPE html><html lang="${lang}"><head><meta charset="utf-8"><title>E-postsignatur</title></head><body>${html}</body></html>`;
}
