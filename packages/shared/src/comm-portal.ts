// Kommunikationsportalen (CLAUDE.md § 62) — REN modul utan IO, delad av
// portalens sida (förvalidering i webbläsaren), upload-routen och server-
// actions (säkerhetsgränsen).
//
// Portalen samlar allt personalen behöver för att kommunicera i Movexums
// profil: varumärkesmaterial, mallar som öppnar chatten med rätt agent och
// kanaler.
// Materialet (manualer, presskit, Office-mallar, signaturer) laddas upp som
// rader i `comm_resources`; agenterna är vanliga `tools`-rader (§ 9.11).

// ─── Roller ─────────────────────────────────────────────────────────────────

/** Läser portalen (samma krets som modulens rolesAllowed). */
export const COMM_READ_ROLES = ['admin', 'incubator_lead', 'coach', 'mentor', 'observer'] as const;
/** Lägger till, ändrar och tar bort material. Speglar update/delete-regeln i migration 1700000226. */
export const COMM_MANAGE_ROLES = ['admin', 'incubator_lead', 'coach'] as const;
/** Installerar portalens AI-agenter (samma krets som skapar agenter i Verktygslådan, § 9.11). */
export const COMM_AGENT_ADMIN_ROLES = ['admin', 'incubator_lead'] as const;

// ─── Material i portalen ────────────────────────────────────────────────────

/**
 * Sektioner i portalen. MÅSTE spegla select-värdena i migration 1700000226
 * (+ `bildbank`, migration 1700000228; + `logotyper`, migration 1700000229).
 */
export const COMM_RESOURCE_SECTIONS = ['varumarke', 'logotyper', 'bildbank', 'mallar', 'kanaler', 'riktlinjer'] as const;
export type CommResourceSection = (typeof COMM_RESOURCE_SECTIONS)[number];

export const COMM_RESOURCE_SECTION_META: Record<CommResourceSection, { label: string; description: string }> = {
  varumarke: {
    label: 'Varumärke & grafisk profil',
    description: 'Så ser Movexum ut i alla kanaler: logotyper, färger, typsnitt och bildspråk.'
  },
  logotyper: {
    label: 'Logotyper',
    description: 'Movexums logotypfiler i de format och färger som får användas.'
  },
  bildbank: {
    label: 'Bildbank',
    description:
      'Movexums foton. Genererade presentationer, rapporter och dokument använder dem på omslag, sektioner och citat — ladda upp bilder ni har rätt att använda utåt.'
  },
  mallar: {
    label: 'Mallar',
    description: 'Färdiga mallar och AI-agenter som skapar material i Movexums profil.'
  },
  kanaler: {
    label: 'Kanaler',
    description: 'Var vi kommunicerar och hur — nyhetsbrev, anslagstavla, event och sociala medier.'
  },
  riktlinjer: {
    label: 'Riktlinjer & tonalitet',
    description: 'Hur vi skriver: tonalitetsguide, ordlista och exempeltexter.'
  }
};

/** Märkning av materialet: får det användas utåt, eller bara internt? */
export const COMM_RESOURCE_BADGES = ['extern', 'intern'] as const;
export type CommResourceBadge = (typeof COMM_RESOURCE_BADGES)[number];

export const COMM_RESOURCE_BADGE_LABEL: Record<CommResourceBadge, string> = {
  extern: 'Extern',
  intern: 'Intern'
};

export const COMM_RESOURCE_TITLE_MAX = 120;
export const COMM_RESOURCE_DESCRIPTION_MAX = 400;
export const COMM_RESOURCE_URL_MAX = 500;

/** Filtaket per material. MÅSTE spegla maxSize i migration 1700000226. */
export const COMM_RESOURCE_MAX_BYTES = 50 * 1024 * 1024;

/**
 * Tillåtna filtyper. MÅSTE spegla mimeTypes i migration 1700000226.
 * Filerna serveras ALLTID som nedladdning (Content-Disposition: attachment)
 * via den tenant-scopade proxyn — en SVG körs därför aldrig på appens origin.
 */
export const COMM_RESOURCE_MIMES = [
  'application/pdf',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  'application/vnd.openxmlformats-officedocument.presentationml.template',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.template',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'image/png',
  'image/jpeg',
  'image/webp',
  'image/svg+xml',
  'application/postscript',
  'application/zip',
  'text/plain',
  'text/markdown'
] as const;
export type CommResourceMime = (typeof COMM_RESOURCE_MIMES)[number];

const EXT_TO_MIME: Record<string, CommResourceMime> = {
  pdf: 'application/pdf',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  potx: 'application/vnd.openxmlformats-officedocument.presentationml.template',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  dotx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.template',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
  svg: 'image/svg+xml',
  eps: 'application/postscript',
  ai: 'application/postscript',
  zip: 'application/zip',
  txt: 'text/plain',
  md: 'text/markdown'
};

/** Kort etikett för filtypen (visas på kortet). */
export function commResourceKindLabel(mime: string | undefined, filename?: string): string {
  const ext = (filename || '').toLowerCase().match(/\.([a-z0-9]+)$/)?.[1] ?? '';
  if (ext) return ext.toUpperCase();
  const hit = Object.entries(EXT_TO_MIME).find(([, m]) => m === mime);
  return hit ? hit[0].toUpperCase() : 'FIL';
}

/** Mime ur webbläsarens typ, med filändelsen som reserv (Windows rapporterar ofta ingen typ). */
export function resolveCommResourceMime(type: string, name?: string): CommResourceMime | null {
  const t = (type || '').toLowerCase().split(';')[0].trim();
  const ext = (name || '').toLowerCase().match(/\.([a-z0-9]+)$/)?.[1] ?? '';
  // Ändelsen vinner för de format webbläsare ofta märker fel (zip, eps, md, potx/dotx).
  if (ext && EXT_TO_MIME[ext] && (t === '' || t === 'application/octet-stream' || !(COMM_RESOURCE_MIMES as readonly string[]).includes(t))) {
    return EXT_TO_MIME[ext];
  }
  if ((COMM_RESOURCE_MIMES as readonly string[]).includes(t)) return t as CommResourceMime;
  if (t === 'application/x-zip-compressed') return 'application/zip';
  return null;
}

export type CommResourceFileValidation = { ok: true; mime: CommResourceMime } | { ok: false; error: string };

export function validateCommResourceFile(file: { type: string; size: number; name?: string }): CommResourceFileValidation {
  const mime = resolveCommResourceMime(file.type, file.name);
  if (!mime) {
    return {
      ok: false,
      error: 'Filtypen stöds inte. Välj PDF, PowerPoint, Word, Excel, bild (PNG/JPG/WEBP/SVG), EPS, ZIP eller text.'
    };
  }
  if (!Number.isFinite(file.size) || file.size <= 0) return { ok: false, error: 'Filen verkar vara tom.' };
  if (file.size > COMM_RESOURCE_MAX_BYTES) {
    return { ok: false, error: `Filen är för stor (max ${Math.round(COMM_RESOURCE_MAX_BYTES / (1024 * 1024))} MB).` };
  }
  return { ok: true, mime };
}

// ─── Logotyper ──────────────────────────────────────────────────────────────

/**
 * Bakgrunden en logotyp förhandsvisas på: en vit logotyp behöver mörk yta för
 * att synas. MÅSTE spegla select-värdena i migration 1700000229.
 */
export const COMM_LOGO_BACKDROPS = ['light', 'dark'] as const;
export type CommLogoBackdrop = (typeof COMM_LOGO_BACKDROPS)[number];

export const COMM_LOGO_BACKDROP_LABEL: Record<CommLogoBackdrop, string> = {
  light: 'Ljus bakgrund',
  dark: 'Mörk bakgrund'
};

/** Okänt/saknat värde ⇒ ljus bakgrund (även mot ett schema utan fältet). */
export function normalizeCommLogoBackdrop(raw: unknown): CommLogoBackdrop {
  return raw === 'dark' ? 'dark' : 'light';
}

/** Logotypfiler: vektor (SVG, EPS/AI, PDF), raster (PNG/JPG/WEBP) eller ett ZIP-paket. */
export const COMM_LOGO_MIMES = [
  'image/svg+xml',
  'image/png',
  'image/jpeg',
  'image/webp',
  'application/postscript',
  'application/pdf',
  'application/zip'
] as const;

/** Format som kan förhandsvisas som bild i portalen. */
export const COMM_LOGO_PREVIEW_MIMES = ['image/svg+xml', 'image/png', 'image/jpeg', 'image/webp'] as const;

export function isCommLogoPreviewable(mime: string | undefined): boolean {
  return (COMM_LOGO_PREVIEW_MIMES as readonly string[]).includes(mime || '');
}

/** Validerar att ett material under Logotyper är en logotypfil. */
export function validateCommLogo(mime: string): { ok: true } | { ok: false; error: string } {
  return (COMM_LOGO_MIMES as readonly string[]).includes(mime)
    ? { ok: true }
    : { ok: false, error: 'Logotyper laddas upp som SVG, PNG, JPG, WEBP, EPS/AI, PDF eller ZIP.' };
}

// ─── Logotyper i dokument (§ 66) ─────────────────────────────────────────────
// Presentationer, rapporter, brev och PDF:er bär tenantens uppladdade
// logotyper — en för ljus yta och en för mörk. Dokumenten kan bara bädda in
// PNG och JPEG, så en logotyp i SVG eller WEBP (eller en mycket stor bild) får
// en PNG-version (`raster`) som webbläsaren gör vid uppladdningen.

/** Format dokumenten kan bädda in direkt. */
export const COMM_LOGO_EMBED_MIMES = ['image/png', 'image/jpeg'] as const;

/** Större logotypfiler än så bäddas inte in som de är — de får en PNG-version. */
export const COMM_LOGO_EMBED_MAX_BYTES = 1_000_000;

/** PNG-versionens tak. MÅSTE spegla maxSize i migration 1700000231. */
export const COMM_LOGO_RASTER_MAX_BYTES = 2_000_000;

/** PNG-versionens längsta sida i bildpunkter (skarp även på ett omslag). */
export const COMM_LOGO_RASTER_MAX_EDGE = 1600;

/** Format webbläsaren kan göra en PNG-version av. */
export const COMM_LOGO_RASTERIZABLE_MIMES = ['image/svg+xml', 'image/webp', 'image/png', 'image/jpeg'] as const;

export interface CommLogoCandidate {
  mime?: string;
  size_bytes?: number;
  /** Filnamnet i fältet `file` (tomt = ingen fil). */
  file?: string;
  /** Filnamnet i fältet `raster` (tomt = ingen PNG-version). */
  raster?: string;
  backdrop?: CommLogoBackdrop;
  sort_order?: number;
  title?: string;
  /** Portalens märkning: `intern` = får inte delas utåt. */
  badge?: string;
}

/**
 * Vilken fil dokumenten bäddar in för en logotyp: PNG-versionen när den
 * finns, annars originalet om det är en PNG/JPEG av rimlig storlek. null =
 * logotypen kan inte användas i dokument (än).
 */
export function commLogoEmbedSource(row: CommLogoCandidate): 'raster' | 'file' | null {
  if (row.raster) return 'raster';
  if (!row.file) return null;
  if (!(COMM_LOGO_EMBED_MIMES as readonly string[]).includes(row.mime || '')) return null;
  if (row.size_bytes && row.size_bytes > COMM_LOGO_EMBED_MAX_BYTES) return null;
  return 'file';
}

/** Saknar logotypen en PNG-version som webbläsaren kan skapa? */
export function commLogoNeedsRaster(row: CommLogoCandidate): boolean {
  if (!row.file || commLogoEmbedSource(row)) return false;
  return (COMM_LOGO_RASTERIZABLE_MIMES as readonly string[]).includes(row.mime || '');
}

/** Får logotypen användas som organisationens logotyp (dokument, mejl, publika ytor)? */
export function commLogoUsable(row: CommLogoCandidate): boolean {
  // En logotyp märkt "intern" (t.ex. ett utkast) lämnar aldrig portalen.
  return row.badge !== 'intern' && commLogoEmbedSource(row) !== null;
}

/**
 * Logotyperna dokument, mejl och appens ytor använder: den första (i
 * portalens ordning) per bakgrund som går att bädda in och som INTE är märkt
 * "intern". `light` = logotypen för ljus yta, `dark` = logotypen för mörk yta
 * (den vita). null = ingen uppladdad logotyp passar.
 */
export function pickDocumentLogos<T extends CommLogoCandidate>(rows: T[]): { light: T | null; dark: T | null } {
  const sorted = sortCommResources(rows);
  const pick = (backdrop: CommLogoBackdrop) =>
    sorted.find((r) => normalizeCommLogoBackdrop(r.backdrop) === backdrop && commLogoUsable(r)) ?? null;
  return { light: pick('light'), dark: pick('dark') };
}

/** Bildbanken tar bara foton som dokumenten kan bädda in (JPEG/PNG). */
export const COMM_PHOTO_MIMES = ['image/jpeg', 'image/png'] as const;

/** Längsta sida som bildbanksfoton skalas ned till i webbläsaren före uppladdning. */
export const COMM_PHOTO_MAX_EDGE = 2400;

/** Foton större än så här bäddas inte in i genererade dokument (filstorleken skenar). */
export const COMM_PHOTO_EMBED_MAX_BYTES = 6 * 1024 * 1024;

/** Validerar att ett material i bildbanken är ett foto (JPEG/PNG). */
export function validateCommPhoto(mime: string): { ok: true } | { ok: false; error: string } {
  return (COMM_PHOTO_MIMES as readonly string[]).includes(mime)
    ? { ok: true }
    : { ok: false, error: 'Bildbanken tar bara foton i JPEG eller PNG.' };
}

/** Albumnamnets längd. MÅSTE spegla max i migration 1700000229. */
export const COMM_ALBUM_MAX = 60;

/** Högst så här många filer per uppladdning (foton eller logotyper). */
export const COMM_BULK_UPLOAD_MAX = 100;

/** Rubrik ur ett filnamn: utan ändelse, med blanksteg i stället för - och _. */
export function commTitleFromFilename(name: string): string {
  const base = String(name || '')
    .replace(/^.*[\\/]/, '')
    .replace(/\.[a-z0-9]{1,5}$/i, '')
    .replace(/[\u0000-\u001f\u007f]+/g, ' ')
    .replace(/[-_]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, COMM_RESOURCE_TITLE_MAX);
  if (!base) return 'Namnlös';
  return base.charAt(0).toUpperCase() + base.slice(1);
}

export interface CommPhotoAlbum<T> {
  /** Albumets namn; tom sträng = foton utan album. */
  album: string;
  label: string;
  items: T[];
}

/**
 * Grupperar bildbankens foton i album: namngivna album i svensk bokstavs-
 * ordning (skiftlägesokänsligt — "event" och "Event" är samma album), foton
 * utan album sist. Ordningen inom ett album är den inkommande (sort_order).
 */
export function groupCommPhotosByAlbum<T extends { album?: string }>(photos: T[]): CommPhotoAlbum<T>[] {
  const named = new Map<string, CommPhotoAlbum<T>>();
  const loose: T[] = [];
  for (const p of photos) {
    const name = (p.album || '').trim();
    if (!name) {
      loose.push(p);
      continue;
    }
    const key = name.toLocaleLowerCase('sv');
    const hit = named.get(key);
    if (hit) hit.items.push(p);
    else named.set(key, { album: name, label: name, items: [p] });
  }
  const out = [...named.values()].sort((a, b) => a.label.localeCompare(b.label, 'sv'));
  if (loose.length) out.push({ album: '', label: out.length ? 'Övriga foton' : 'Alla foton', items: loose });
  return out;
}

/**
 * Väljer foton ur bildbanken till ett dokument: uttryckligt valda först (i
 * vald ordning), annars en stabil rotation utifrån dokumentets titel — samma
 * titel ger samma bilder, olika dokument får olika.
 */
export function pickCommPhotos<T extends { id: string }>(photos: T[], seed: string, max: number, preferIds: string[] = []): T[] {
  if (!photos.length || max <= 0) return [];
  const byId = new Map(photos.map((p) => [p.id, p]));
  const chosen: T[] = [];
  for (const id of preferIds) {
    const p = byId.get(id);
    if (p && !chosen.includes(p)) chosen.push(p);
  }
  if (chosen.length) return chosen.slice(0, max);
  let h = 2166136261;
  for (const ch of String(seed)) h = Math.imul(h ^ ch.charCodeAt(0), 16777619);
  const start = (h >>> 0) % photos.length;
  const out: T[] = [];
  for (let i = 0; i < Math.min(max, photos.length); i++) out.push(photos[(start + i) % photos.length]);
  return out;
}

/**
 * Normaliserar en länk till ett material: intern sökväg (`/…`, aldrig `//…`)
 * eller https utan inloggningsuppgifter. Allt annat (http, javascript:,
 * data:, mailto:) ⇒ null.
 */
export function normalizeCommResourceLink(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const s = raw.trim();
  if (!s || s.length > COMM_RESOURCE_URL_MAX) return null;
  if (/[\s\u0000-\u001f\\]/.test(s)) return null;
  if (s.startsWith('/')) return s.startsWith('//') ? null : s;
  const withScheme = /^[a-z][a-z0-9+.-]*:/i.test(s) ? s : `https://${s}`;
  let url: URL;
  try {
    url = new URL(withScheme);
  } catch {
    return null;
  }
  if (url.protocol !== 'https:') return null;
  if (url.username || url.password) return null;
  if (!url.hostname.includes('.')) return null;
  return url.toString();
}

function cleanLine(raw: unknown, max: number): string {
  if (typeof raw !== 'string') return '';
  return raw.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
}

export interface CommResourceInput {
  title?: unknown;
  description?: unknown;
  section?: unknown;
  badge?: unknown;
  link_url?: unknown;
  sort_order?: unknown;
  backdrop?: unknown;
  album?: unknown;
}

export interface CleanCommResource {
  title: string;
  description: string;
  section: CommResourceSection;
  badge: CommResourceBadge | '';
  link_url: string;
  sort_order: number;
  /** Bara logotyper bär en bakgrund; tomt för allt annat. */
  backdrop: CommLogoBackdrop | '';
  /** Bara bildbankens foton ligger i album; tomt för allt annat. */
  album: string;
}

export type CommResourceValidation = { ok: true; value: CleanCommResource } | { ok: false; error: string };

/**
 * Validerar metadata för ett material. Länken är frivillig här — anroparen
 * kräver länk ELLER fil (en fil laddas upp i samma steg via routen).
 */
export function validateCommResourceInput(input: CommResourceInput): CommResourceValidation {
  const title = cleanLine(input.title, COMM_RESOURCE_TITLE_MAX);
  if (!title) return { ok: false, error: 'Ange en rubrik.' };
  const section = typeof input.section === 'string' ? input.section : '';
  if (!(COMM_RESOURCE_SECTIONS as readonly string[]).includes(section)) {
    return { ok: false, error: 'Välj en sektion.' };
  }
  const badgeRaw = typeof input.badge === 'string' ? input.badge : '';
  const badge = (COMM_RESOURCE_BADGES as readonly string[]).includes(badgeRaw) ? (badgeRaw as CommResourceBadge) : '';
  const linkRaw = typeof input.link_url === 'string' ? input.link_url.trim() : '';
  const link = linkRaw ? normalizeCommResourceLink(linkRaw) : '';
  if (linkRaw && !link) {
    return { ok: false, error: 'Länken måste vara en https-adress eller en sökväg i plattformen (börjar med /).' };
  }
  const sortRaw = Number(input.sort_order);
  const sort_order = Number.isFinite(sortRaw) ? Math.max(0, Math.min(9999, Math.round(sortRaw))) : 100;
  return {
    ok: true,
    value: {
      title,
      description: cleanLine(input.description, COMM_RESOURCE_DESCRIPTION_MAX),
      section: section as CommResourceSection,
      badge,
      link_url: link || '',
      sort_order,
      backdrop: section === 'logotyper' ? normalizeCommLogoBackdrop(input.backdrop) : '',
      album: section === 'bildbank' ? cleanLine(input.album, COMM_ALBUM_MAX) : ''
    }
  };
}

export interface SortableCommResource {
  sort_order?: number;
  title?: string;
}

/** Sorterar materialet: sort_order, sedan rubrik (svensk ordning). */
export function sortCommResources<T extends SortableCommResource>(items: T[]): T[] {
  return [...items].sort((a, b) => {
    const sa = Number.isFinite(a.sort_order) ? (a.sort_order as number) : 100;
    const sb = Number.isFinite(b.sort_order) ? (b.sort_order as number) : 100;
    if (sa !== sb) return sa - sb;
    return (a.title || '').localeCompare(b.title || '', 'sv');
  });
}

// ─── Länk till chatten med rätt agent ───────────────────────────────────────

/** Taket på en förifylld fråga i chattlänken. */
export const CHAT_PREFILL_MAX = 1500;

const RECORD_ID_RE = /^[a-z0-9]{15}$/;

/** Är värdet ett PocketBase-id (15 tecken a–z/0–9)? */
export function isRecordId(value: unknown): value is string {
  return typeof value === 'string' && RECORD_ID_RE.test(value);
}

/**
 * Bygger länken som öppnar chatten med en agent förvald och (valfritt) en
 * fråga förifylld i rutan. Frågan SKICKAS aldrig automatiskt — användaren
 * läser, justerar och skickar själv (människa-i-loopen).
 */
export function chatAgentHref(agentId: string, prompt?: string): string {
  const params = new URLSearchParams();
  if (isRecordId(agentId)) params.set('agent', agentId);
  // Ledande blanksteg bort, avslutande behålls ("Skriv ett brev till ") så
  // att användaren kan skriva vidare direkt.
  const q = (prompt || '').replace(/^\s+/, '').slice(0, CHAT_PREFILL_MAX);
  if (q.trim()) params.set('q', q);
  const qs = params.toString();
  return qs ? `/chatt?${qs}` : '/chatt';
}

/** Tolkar chattlänkens parametrar (sidan är gränsen — allt annat släpps). */
export function parseChatDeepLink(params: { agent?: unknown; q?: unknown }): { agentId: string | null; prompt: string } {
  const agent = Array.isArray(params.agent) ? params.agent[0] : params.agent;
  const q = Array.isArray(params.q) ? params.q[0] : params.q;
  return {
    agentId: isRecordId(agent) ? agent : null,
    prompt:
      typeof q === 'string' && q.trim()
        ? q.replace(/\u0000/g, '').replace(/^\s+/, '').slice(0, CHAT_PREFILL_MAX)
        : ''
  };
}
