import 'server-only';
import type PocketBase from 'pocketbase';
import {
  COMM_LOGO_RASTER_MAX_BYTES,
  commLogoEmbedSource,
  commLogoUsable,
  sortCommResources,
  normalizeCommLogoBackdrop,
  pickDocumentLogos,
  type CommLogoBackdrop
} from '@platform/shared';
import { getServerPbUrl } from '@/lib/pb-url';
import { getSuperuserPbOrNull } from '@/lib/integrations/credentials';
import { LruCache } from '@/lib/ai/lru';
import { COMM_RESOURCES_COLLECTION } from '@/lib/communication/data';
import { resolveLoginBrandingTenant } from '@/lib/login-branding.server';
import { readImageInfo } from './image-size';
import { loadBuiltinLogo } from './assets';
import { LOGO_RATIO } from './brand';
import { fitLogo } from './deck-layout';
import { isSymbolLogo } from './doc-layout';
import type { DocumentLogo, DocumentLogos } from './types';

// Organisationens logotyper (§ 66) — EN väg för allt plattformen skapar eller
// visar: dokument (presentationer, rapporter, brev, PDF:er), mejl och appens
// egna ytor. Ordningen per yta (ljus / mörk):
//
//   1. Kommunikationsportalens logotyper — den första i portalens ordning som
//      går att bädda in (PNG/JPEG, eller logotypens PNG-version).
//   2. Logotypen under Inställningar → Utseende (när den är PNG/JPEG).
//   3. Plattformens inbyggda bild.
//
// Logotypen är alltid en bild — den skrivs aldrig ut som text.
//
// Läser med anroparens token (RLS: staff/observer i tenanten) och hämtar
// filen server-side med en kortlivad fil-token — samma väg som bildbankens
// foton (photos.server.ts). Ser anroparens token inga logotyper (en
// bolagsmedlem som laddar ned sin de minimis-försäkran, eller PocketBase
// tysta regel-nekande § 21.3) läses de med den cachade superusern: logotypen
// är organisationens ansikte utåt och står på dokument och mejl mottagaren
// ändå får. `tenant` kommer alltid från serverns session eller från posten
// som visas, aldrig från klientens indata utan kontroll, och varje rad
// kontrolleras mot den i koden. Fail-soft: kan en logotyp inte läsas används
// nästa i ordningen, och dokumentet byggs ändå.

interface LogoRow {
  id: string;
  file: string;
  raster: string;
  mime: string;
  size_bytes: number;
  title: string;
  sort_order: number;
  backdrop: CommLogoBackdrop;
  /** Portalens märkning — `intern` används aldrig som logotyp. */
  badge: string;
  updated: string;
}

export type DocumentLogoSource = 'uploaded' | 'tenant' | 'builtin' | 'none';
export type LogoSurface = 'light' | 'dark';

export interface LoadedDocumentLogos {
  logos: DocumentLogos;
  /** Varifrån varje logotyp kommer. */
  source: { light: DocumentLogoSource; dark: DocumentLogoSource };
  /** Vilken uppladdad logotyp (comm_resources-id) som används per yta. */
  ids: { light: string | null; dark: string | null };
  /** Nyckel som byts när en logotyp byts — för webbläsarens cache. */
  version: string;
}

const TENANT_ID = /^[a-z0-9]{15}$/;

/** Så många uppladdade logotyper per yta prövas som symbol. */
const SYMBOL_CANDIDATES = 8;

// Bildfilerna cachas per (post, uppdaterad, fält): listningen görs alltid
// (en billig fråga), så ett byte i portalen slår igenom direkt, men filen
// hämtas inte om för varje sparning i dokumentpanelen.
const bytesCache = new LruCache<string, DocumentLogo>(32);

async function fetchImage(url: string, key: string): Promise<DocumentLogo | null> {
  const cached = bytesCache.get(key);
  if (cached) return cached;
  try {
    const res = await fetch(url, { cache: 'no-store', signal: AbortSignal.timeout(10_000) });
    if (!res.ok) return null;
    const body = new Uint8Array(await res.arrayBuffer());
    if (body.length > COMM_LOGO_RASTER_MAX_BYTES) return null;
    // EGEN kopia av bilden. Bufferten som fetch lämnar kan bli ogiltig
    // ("detached") när requesten som hämtade den är klar — och den här posten
    // lever kvar i minnet över många requests. Utan kopian svarade
    // logotypens adress 500 vid nästa visning.
    const data = Buffer.allocUnsafeSlow(body.length);
    data.set(body);
    // Formatet avgörs av filens innehåll, aldrig av den lagrade mime-typen.
    const info = readImageInfo(data);
    if (!info) return null;
    const logo: DocumentLogo = { data, type: info.type, width: info.width, height: info.height };
    bytesCache.set(key, logo);
    return logo;
  } catch {
    return null;
  }
}

function fetchLogo(row: LogoRow, token: string): Promise<DocumentLogo | null> {
  const field = commLogoEmbedSource(row);
  if (!field) return Promise.resolve(null);
  const filename = field === 'raster' ? row.raster : row.file;
  const base = getServerPbUrl().replace(/\/$/, '');
  const url = `${base}/api/files/${COMM_RESOURCES_COLLECTION}/${row.id}/${encodeURIComponent(filename)}?token=${encodeURIComponent(token)}`;
  return fetchImage(url, `${row.id}:${row.updated}:${filename}`);
}

async function listLogoRows(client: PocketBase, tenant: string): Promise<LogoRow[]> {
  const res = await client.collection(COMM_RESOURCES_COLLECTION).getList(1, 100, {
    filter: client.filter('tenant = {:tenant} && section = "logotyper"', { tenant }),
    fields: 'id,tenant,file,raster,mime,size_bytes,title,sort_order,backdrop,badge,updated'
  });
  return (res.items as unknown as Array<Record<string, unknown>>)
    .filter((r) => String(r.tenant ?? '') === tenant)
    .map((r) => ({
      id: String(r.id),
      file: String(r.file ?? ''),
      raster: String(r.raster ?? ''),
      mime: String(r.mime ?? ''),
      size_bytes: Number(r.size_bytes) || 0,
      title: String(r.title ?? ''),
      sort_order: Number.isFinite(Number(r.sort_order)) ? Number(r.sort_order) : 100,
      backdrop: normalizeCommLogoBackdrop(r.backdrop),
      badge: String(r.badge ?? ''),
      updated: String(r.updated ?? '')
    }));
}

/** Logotypen under Inställningar → Utseende, när den går att bädda in (PNG/JPEG). */
async function tenantSettingLogo(
  client: PocketBase,
  tenant: string,
  surface: LogoSurface
): Promise<{ logo: DocumentLogo; key: string } | null> {
  try {
    const rec = (await client.collection('tenants').getOne(tenant, { fields: 'id,logo_light,logo_dark' })) as unknown as Record<
      string,
      unknown
    >;
    if (String(rec.id ?? '') !== tenant) return null;
    const filename = String((surface === 'light' ? rec.logo_light : rec.logo_dark) ?? '');
    if (!filename || !/\.(png|jpe?g)$/i.test(filename)) return null;
    const base = getServerPbUrl().replace(/\/$/, '');
    const logo = await fetchImage(`${base}/api/files/tenants/${tenant}/${encodeURIComponent(filename)}`, `tenant:${tenant}:${filename}`);
    return logo ? { logo, key: filename } : null;
  } catch {
    return null;
  }
}

/** Logotyperna tenantens dokument ritas med (uppladdade, annars inställningens, annars den inbyggda bilden). */
export async function loadDocumentLogos(pb: PocketBase, tenant: string): Promise<LoadedDocumentLogos> {
  const [builtinLight, builtinDark] = await Promise.all([loadBuiltinLogo('light'), loadBuiltinLogo('dark')]);
  const out: LoadedDocumentLogos = {
    logos: { ...(builtinLight ? { light: builtinLight } : {}), ...(builtinDark ? { dark: builtinDark } : {}) },
    source: { light: builtinLight ? 'builtin' : 'none', dark: builtinDark ? 'builtin' : 'none' },
    ids: { light: null, dark: null },
    version: 'builtin'
  };
  if (!TENANT_ID.test(tenant)) return out;

  let client = pb;
  let rows: LogoRow[] = [];
  try {
    rows = await listLogoRows(pb, tenant);
  } catch {
    rows = [];
  }
  if (!rows.length) {
    const su = await getSuperuserPbOrNull().catch(() => null);
    if (su) {
      client = su;
      try {
        rows = await listLogoRows(su, tenant);
      } catch {
        rows = [];
      }
    }
  }

  const picked = pickDocumentLogos(rows);
  let token = '';
  if (picked.light || picked.dark) {
    try {
      token = await client.files.getToken();
    } catch {
      token = '';
    }
  }
  const keys: string[] = [];
  for (const surface of ['light', 'dark'] as const) {
    const row = picked[surface];
    const uploaded = row && token ? await fetchLogo(row, token) : null;
    if (uploaded && row) {
      out.logos[surface] = uploaded;
      out.source[surface] = 'uploaded';
      out.ids[surface] = row.id;
      keys.push(`${row.id}${row.updated.replace(/\D/g, '').slice(0, 14)}`);
      continue;
    }
    const setting = await tenantSettingLogo(client, tenant, surface);
    if (setting) {
      out.logos[surface] = setting.logo;
      out.source[surface] = 'tenant';
      keys.push(`t${setting.key.replace(/[^a-z0-9]/gi, '').slice(-12)}`);
      continue;
    }
    keys.push('b');
  }
  // Symbolen (§ 68): den första UPPLADDADE logotypen per yta som är ungefär
  // kvadratisk. Bara den får ligga som mönster i bakgrunden — en ordbild,
  // inställningens logotyp eller den inbyggda bilden används aldrig så.
  if (token) {
    for (const surface of ['light', 'dark'] as const) {
      const candidates = sortCommResources(rows)
        .filter((r) => r.backdrop === surface && commLogoUsable(r))
        .slice(0, SYMBOL_CANDIDATES);
      for (const row of candidates) {
        const logo = await fetchLogo(row, token);
        if (logo && isSymbolLogo(logo.width, logo.height)) {
          out.logos[surface === 'light' ? 'symbolLight' : 'symbolDark'] = logo;
          keys.push(`s${row.id}${row.updated.replace(/\D/g, '').slice(0, 14)}`);
          break;
        }
      }
    }
  }
  out.version = keys.join('-');
  return out;
}

/** Logotypen för ljus yta — för PDF:er som byggs utanför dokumentmotorn (försäkran, rapporter). */
export async function loadTenantLogo(pb: PocketBase, tenant: string): Promise<DocumentLogo | null> {
  try {
    return (await loadDocumentLogos(pb, tenant)).logos.light ?? null;
  } catch {
    return null;
  }
}

// ── Logotypen utanför dokumenten: mejl, sidmeny, inloggning, publika sidor ──

const BRAND_TTL_MS = 60_000;
const brandCache = new Map<string, { at: number; value: Promise<LoadedDocumentLogos> }>();

/** Segmentet i den publika adressen för "plattformens tenant" (samma som /login visar). */
export const DEFAULT_LOGO_TENANT = 'default';

/**
 * Tenantens logotyper utan session (publika sidor, mejl, sidmenyn) — läses
 * med den cachade superusern och hålls i minnet en minut per tenant, så en
 * publik sida eller ett mejl som öppnas av många inte blir en fråga per visning.
 */
export async function loadBrandLogos(tenant: string): Promise<LoadedDocumentLogos> {
  // Bara tenants som FINNS får en egen läsning. Ett påhittat id (den publika
  // adressen tar vilket id som helst) delar den inbyggda bilden och kostar
  // ingen databasfråga — annars kunde vem som helst driva frågor mot
  // PocketBase genom att byta id i adressen.
  const key = tenant && (await isKnownTenant(tenant)) ? tenant : '';
  const now = Date.now();
  const hit = brandCache.get(key);
  if (hit && now - hit.at < BRAND_TTL_MS) return hit.value;
  const value = (async () => {
    const su = key ? await getSuperuserPbOrNull().catch(() => null) : null;
    // Utan tenant eller superuser finns bara den inbyggda bilden att visa.
    return su ? loadDocumentLogos(su, key) : builtinLogos();
  })();
  brandCache.set(key, { at: now, value });
  if (brandCache.size > 200) brandCache.delete(brandCache.keys().next().value as string);
  return value;
}

/** Bara plattformens inbyggda bild (ingen tenant, ingen databasfråga). */
function builtinLogos(): Promise<LoadedDocumentLogos> {
  return loadDocumentLogos({} as PocketBase, '');
}

// Vilka tenants som finns — en läsning per minut, oavsett hur många
// logotyper som hämtas. null = kunde inte läsas (ingen superuser / PB nere).
const TENANT_LIST_MAX = 500;
let knownTenants: { at: number; ids: Promise<Set<string> | null> } | null = null;

function loadKnownTenants(): Promise<Set<string> | null> {
  const now = Date.now();
  if (knownTenants && now - knownTenants.at < BRAND_TTL_MS) return knownTenants.ids;
  const ids = (async () => {
    try {
      const su = await getSuperuserPbOrNull();
      if (!su) return null;
      const res = await su.collection('tenants').getList(1, TENANT_LIST_MAX, { fields: 'id' });
      return new Set(res.items.map((r) => String(r.id)));
    } catch {
      return null;
    }
  })();
  knownTenants = { at: now, ids };
  return ids;
}

async function isKnownTenant(tenant: string): Promise<boolean> {
  if (!TENANT_ID.test(tenant)) return false;
  const ids = await loadKnownTenants();
  return ids ? ids.has(tenant) : false;
}

// Tenanten som /login visar — hålls en minut, så adressen `default` inte
// kostar en uppslagning per bild.
let defaultTenant: { at: number; id: Promise<string> } | null = null;

function loadDefaultTenant(): Promise<string> {
  const now = Date.now();
  if (defaultTenant && now - defaultTenant.at < BRAND_TTL_MS) return defaultTenant.id;
  const id = resolveLoginBrandingTenant()
    .then((row) => (row?.id && TENANT_ID.test(row.id) ? row.id : ''))
    .catch(() => '');
  defaultTenant = { at: now, id };
  return id;
}

/** Logotypen för ljus yta utan session — för PDF:er som en publik sida lämnar ut (quizresultat, chattsammanfattning). */
export async function loadPublicLogo(tenant: string): Promise<DocumentLogo | null> {
  try {
    return (await loadBrandLogos(tenant)).logos.light ?? null;
  } catch {
    return null;
  }
}

/**
 * Tenanten bakom ett segment i den publika adressen: ett tenant-id, eller
 * `default` = tenanten som /login visar. Tom sträng = ingen tenant kunde
 * avgöras (bara den inbyggda bilden finns); null = ogiltigt segment.
 */
export async function resolveLogoTenant(segment: string): Promise<string | null> {
  if (TENANT_ID.test(segment)) return segment;
  if (segment !== DEFAULT_LOGO_TENANT) return null;
  return loadDefaultTenant();
}

/** Den publika adressen till en tenants logotyp (samma bild för alla — ingen spårning). */
export function brandLogoPath(tenant: string, surface: LogoSurface, version: string): string {
  // Versionen står i sökvägen (inte som frågesträng): adressen byts när
  // logotypen byts, och webbläsare och mejlklienter kan cacha bilden.
  const v = version.toLowerCase().replace(/[^a-z0-9-]/g, '').slice(0, 80);
  return `/api/public/logo/${tenant || DEFAULT_LOGO_TENANT}/${surface}${v ? `-${v}` : ''}`;
}

/** Höjden på logotypens plats överst i ett mejl (bildpunkter). */
export const EMAIL_LOGO_SLOT_PX = 26;

export interface BrandLogoRef {
  /** Sökväg inom appen; gör absolut med appens adress i mejl. */
  url: string;
  /** Mått i bildpunkter för en plats med höjden som begärdes. */
  width: number;
  height: number;
}

/**
 * Logotypen för ljus yta som bild i ett mejl eller en sida: adress + mått för
 * en plats med höjden `slotHeight`. null = ingen bild finns alls.
 */
export async function brandLogoRef(tenant: string, slotHeight: number, surface: LogoSurface = 'light'): Promise<BrandLogoRef | null> {
  try {
    const brand = await loadBrandLogos(tenant);
    const logo = brand.logos[surface];
    if (!logo) return null;
    const box = fitLogo(logo, slotHeight, LOGO_RATIO);
    return {
      url: brandLogoPath(tenant, surface, brand.version),
      width: Math.max(1, Math.round(box.w)),
      height: Math.max(1, Math.round(box.h))
    };
  } catch {
    return null;
  }
}

/**
 * Logotyperna appens egna ytor visar (`<Logo />` i sidmenyn, inloggningen,
 * publika sidor) — SAMMA ordning som i dokument och mejl: Kommunikations-
 * portalens logotyp för ytan, annars den under Inställningar → Utseende
 * (`existing`, som även får vara en SVG), annars plattformens inbyggda bild.
 * Logotypen är alltid en bild — aldrig text.
 */
export async function chromeLogoUrls(
  tenant: string,
  existing: { light?: string; dark?: string } = {}
): Promise<{ light?: string; dark?: string }> {
  if (!TENANT_ID.test(tenant)) return existing;
  try {
    const brand = await loadBrandLogos(tenant);
    const pick = (surface: LogoSurface) => {
      const path = brand.logos[surface] ? brandLogoPath(tenant, surface, brand.version) : undefined;
      return brand.source[surface] === 'uploaded' ? path : (existing[surface] ?? path);
    };
    return { light: pick('light'), dark: pick('dark') };
  } catch {
    return existing;
  }
}
