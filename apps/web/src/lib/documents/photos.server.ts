import 'server-only';
import type PocketBase from 'pocketbase';
import { COMM_PHOTO_EMBED_MAX_BYTES, COMM_PHOTO_MIMES, pickCommPhotos } from '@platform/shared';
import { getServerPbUrl } from '@/lib/pb-url';
import { COMM_RESOURCES_COLLECTION } from '@/lib/communication/data';
import { readImageInfo } from './image-size';
import type { DocumentPhoto } from './types';

// Foton ur Kommunikationsportalens bildbank (§ 62) till genererade dokument.
// Läser med anroparens token (RLS: staff/observer i tenanten) och hämtar
// filen server-side med en kortlivad fil-token — samma väg som portalens
// nedladdningsproxy. Fail-soft: ett foto som inte kan läsas hoppas över och
// dokumentet får en helsvart yta i stället.

interface PhotoRow {
  id: string;
  file: string;
  mime: string;
  size_bytes: number;
  title: string;
}

export interface BildbankPhotos {
  photos: DocumentPhoto[];
  /** Fotonas id:n (comm_resources) i samma ordning som `photos` — sparas med dokumentet (§ 64). */
  ids: string[];
  /** Antal foton i bildbanken (för att kunna säga "lägg in foton" när det är 0). */
  available: number;
  /** Foton som valts uttryckligen per bild (§ 68), per id. Ett id som inte finns i tenantens bildbank saknas här. */
  byId: Record<string, DocumentPhoto>;
}

export async function loadBildbankPhotos(
  pb: PocketBase,
  tenant: string,
  opts: { seed: string; max: number; preferIds?: string[]; explicitIds?: string[] }
): Promise<BildbankPhotos> {
  let rows: PhotoRow[] = [];
  try {
    const res = await pb.collection(COMM_RESOURCES_COLLECTION).getList(1, 300, {
      filter: pb.filter('tenant = {:tenant} && section = "bildbank"', { tenant }),
      fields: 'id,file,mime,size_bytes,title,sort_order',
      sort: 'sort_order,title'
    });
    rows = (res.items as unknown as PhotoRow[]).filter(
      (r) =>
        !!r.file &&
        (COMM_PHOTO_MIMES as readonly string[]).includes(r.mime) &&
        (!r.size_bytes || r.size_bytes <= COMM_PHOTO_EMBED_MAX_BYTES)
    );
  } catch {
    return { photos: [], ids: [], available: 0, byId: {} };
  }
  if (!rows.length) return { photos: [], ids: [], available: 0, byId: {} };

  const chosen = pickCommPhotos(rows, opts.seed, opts.max, opts.preferIds ?? []);
  let token = '';
  try {
    token = await pb.files.getToken();
  } catch {
    return { photos: [], ids: [], available: rows.length, byId: {} };
  }
  const base = getServerPbUrl().replace(/\/$/, '');
  // Varje foto hämtas en gång, även när det både står i tur och är valt för en bild.
  const fetched = new Map<string, DocumentPhoto | null>();
  const fetchPhoto = async (r: PhotoRow): Promise<DocumentPhoto | null> => {
    if (fetched.has(r.id)) return fetched.get(r.id) ?? null;
    let photo: DocumentPhoto | null = null;
    try {
      const url = `${base}/api/files/${COMM_RESOURCES_COLLECTION}/${r.id}/${encodeURIComponent(r.file)}?token=${encodeURIComponent(token)}`;
      const res = await fetch(url, { cache: 'no-store', signal: AbortSignal.timeout(10_000) });
      if (res.ok) {
        const data = Buffer.from(await res.arrayBuffer());
        const info = data.length <= COMM_PHOTO_EMBED_MAX_BYTES ? readImageInfo(data) : null;
        if (info) photo = { data, type: info.type, width: info.width, height: info.height, alt: r.title };
      }
    } catch {
      /* hoppa över fotot */
    }
    fetched.set(r.id, photo);
    return photo;
  };
  const photos: DocumentPhoto[] = [];
  const ids: string[] = [];
  for (const r of chosen) {
    const photo = await fetchPhoto(r);
    if (!photo) continue;
    photos.push(photo);
    ids.push(r.id);
  }
  // Uttryckligt valda foton: bara id:n som finns bland tenantens egna foton.
  const byId: Record<string, DocumentPhoto> = {};
  const rowById = new Map(rows.map((r) => [r.id, r]));
  for (const id of opts.explicitIds ?? []) {
    const r = rowById.get(id);
    const photo = r ? await fetchPhoto(r) : null;
    if (photo) byId[id] = photo;
  }
  return { photos, ids, available: rows.length, byId };
}

export interface BildbankPhotoRef {
  id: string;
  title: string;
  album: string;
  /** Miniatyr via Kommunikationsportalens tenant-scopade proxy (§ 62). */
  url: string;
}

/**
 * Bildbankens foton som går att använda i dokument — för fotoväljaren i
 * dokumentpanelen (§ 68). Läser med anroparens token (RLS); bara id, rubrik
 * och album lämnar funktionen.
 */
export async function listBildbankPhotoRefs(pb: PocketBase, tenant: string): Promise<BildbankPhotoRef[]> {
  try {
    const res = await pb.collection(COMM_RESOURCES_COLLECTION).getList(1, 300, {
      filter: pb.filter('tenant = {:tenant} && section = "bildbank"', { tenant }),
      fields: 'id,file,mime,size_bytes,title,album,sort_order',
      sort: 'sort_order,title'
    });
    return (res.items as unknown as Array<PhotoRow & { album?: string }>)
      .filter(
        (r) =>
          !!r.file &&
          (COMM_PHOTO_MIMES as readonly string[]).includes(r.mime) &&
          (!r.size_bytes || r.size_bytes <= COMM_PHOTO_EMBED_MAX_BYTES)
      )
      .map((r) => ({
        id: r.id,
        title: String(r.title || '').slice(0, 120),
        album: String(r.album || '').slice(0, 60),
        url: `/api/kommunikation/resources/${r.id}/file?thumb=1`
      }));
  } catch {
    return [];
  }
}
