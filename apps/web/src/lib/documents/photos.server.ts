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
}

export async function loadBildbankPhotos(
  pb: PocketBase,
  tenant: string,
  opts: { seed: string; max: number; preferIds?: string[] }
): Promise<BildbankPhotos> {
  let rows: PhotoRow[] = [];
  try {
    const res = await pb.collection(COMM_RESOURCES_COLLECTION).getList(1, 200, {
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
    return { photos: [], ids: [], available: 0 };
  }
  if (!rows.length) return { photos: [], ids: [], available: 0 };

  const chosen = pickCommPhotos(rows, opts.seed, opts.max, opts.preferIds ?? []);
  let token = '';
  try {
    token = await pb.files.getToken();
  } catch {
    return { photos: [], ids: [], available: rows.length };
  }
  const base = getServerPbUrl().replace(/\/$/, '');
  const photos: DocumentPhoto[] = [];
  const ids: string[] = [];
  for (const r of chosen) {
    try {
      const url = `${base}/api/files/${COMM_RESOURCES_COLLECTION}/${r.id}/${encodeURIComponent(r.file)}?token=${encodeURIComponent(token)}`;
      const res = await fetch(url, { cache: 'no-store', signal: AbortSignal.timeout(10_000) });
      if (!res.ok) continue;
      const data = Buffer.from(await res.arrayBuffer());
      if (data.length > COMM_PHOTO_EMBED_MAX_BYTES) continue;
      const info = readImageInfo(data);
      if (!info) continue;
      photos.push({ data, type: info.type, width: info.width, height: info.height, alt: r.title });
      ids.push(r.id);
    } catch {
      /* hoppa över fotot */
    }
  }
  return { photos, ids, available: rows.length };
}
