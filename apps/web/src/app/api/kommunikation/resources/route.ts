import { NextResponse } from 'next/server';
import { revalidatePath } from 'next/cache';
import { getCurrentUser, getServerPb } from '@/lib/auth.server';
import { canAccessModuleForUser, hasRole } from '@/lib/rbac';
import { checkRateLimit, recordFailure } from '@/lib/rate-limit';
import { describePbError, pbFieldErrors } from '@/lib/pb-error';
import { writeWithFallback } from '@/lib/core/write/helpers';
import { logAgentAction } from '@/lib/core/write/audit';
import { COMM_RESOURCES_COLLECTION, getCommResource } from '@/lib/communication/data';
import { readImageInfo } from '@/lib/documents/image-size';
import {
  COMM_LOGO_RASTER_MAX_BYTES,
  COMM_MANAGE_ROLES,
  COMM_RESOURCE_SECTION_META,
  commLogoNeedsRaster,
  isRecordId,
  validateCommLogo,
  validateCommPhoto,
  validateCommResourceFile,
  validateCommResourceInput
} from '@platform/shared';

/**
 * Kommunikationsportalen (CLAUDE.md § 62) — laddar upp ett material med fil
 * (ny rad), eller byter fil på ett befintligt (`id`). Route handler (inte
 * server action) → inte bunden av `serverActions.bodySizeLimit` (§ 18.2).
 *
 * RBAC: admin/incubator_lead/coach, enforce:ad HÄR (createRule pinnar bara
 * tenant + skapare, § 21.3/§ 21.8). Tenant sätts server-side; ett befintligt
 * material tenant-verifieras före filbytet. Auth-cookien är SameSite=Lax →
 * CSRF-skydd. Rate-limit per användare. Filen är `protected` i PB och
 * serveras bara via /api/kommunikation/resources/<id>/file. Loggar är
 * PII-fria (status/id). Riskklass n/a.
 */
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 120;

// Bildbanken och logotyperna laddas upp i omgångar om upp till 100 filer.
const UPLOADS_PER_WINDOW = 300;
const RATE_WINDOW_MS = 10 * 60 * 1000;

export async function POST(request: Request): Promise<Response> {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: 'Ej inloggad.' }, { status: 401 });
  if (
    !canAccessModuleForUser(user.roles, 'kommunikation', user.enabledModules) ||
    !hasRole(user.roles, [...COMM_MANAGE_ROLES])
  ) {
    return NextResponse.json({ error: 'Bara administratörer, inkubatorledning och coacher kan ladda upp material.' }, { status: 403 });
  }
  const rateKey = `comm-resource-upload:${user.id}`;
  if ((await checkRateLimit(rateKey, UPLOADS_PER_WINDOW)).blocked) {
    return NextResponse.json({ error: 'För många uppladdningar — vänta en stund.' }, { status: 429 });
  }
  await recordFailure(rateKey, RATE_WINDOW_MS);

  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    return NextResponse.json({ error: 'Kunde inte läsa filen.' }, { status: 400 });
  }
  const file = form.get('file');
  if (!(file instanceof File)) return NextResponse.json({ error: 'Ingen fil vald.' }, { status: 400 });
  const fileCheck = validateCommResourceFile({ type: file.type, size: file.size, name: file.name });
  if (!fileCheck.ok) return NextResponse.json({ error: fileCheck.error }, { status: 400 });

  const meta = validateCommResourceInput({
    title: form.get('title'),
    description: form.get('description'),
    section: form.get('section'),
    badge: form.get('badge'),
    link_url: form.get('link_url'),
    sort_order: form.get('sort_order'),
    backdrop: form.get('backdrop'),
    album: form.get('album')
  });
  if (!meta.ok) return NextResponse.json({ error: meta.error }, { status: 400 });
  if (meta.value.section === 'bildbank') {
    const photo = validateCommPhoto(fileCheck.mime);
    if (!photo.ok) return NextResponse.json({ error: photo.error }, { status: 400 });
  }
  if (meta.value.section === 'logotyper') {
    const logo = validateCommLogo(fileCheck.mime);
    if (!logo.ok) return NextResponse.json({ error: logo.error }, { status: 400 });
  }

  const pb = await getServerPb();
  const idRaw = String(form.get('id') || '');
  if (idRaw) {
    if (!isRecordId(idRaw)) return NextResponse.json({ error: 'Ogiltigt material.' }, { status: 400 });
    const existing = await getCommResource(pb, user.tenant, idRaw);
    if (!existing) return NextResponse.json({ error: 'Materialet hittades inte.' }, { status: 404 });
  }

  const filename = (file.name || 'fil').slice(0, 200);
  // Node/undici-gotcha: materialisera till Buffer och slå om i en Blob.
  const buffer = Buffer.from(await file.arrayBuffer());
  const fd = new FormData();
  for (const [k, v] of Object.entries(meta.value)) fd.append(k, String(v));
  fd.append('filename', filename);
  fd.append('mime', fileCheck.mime);
  fd.append('size_bytes', String(file.size));
  fd.append('updated_by', user.id);
  fd.append('file', new Blob([buffer], { type: fileCheck.mime }), filename);
  // Logotypens PNG-version (§ 66): webbläsaren ritar den vid uppladdningen så
  // att en SVG kan bäddas in i dokument. Innehållet prövas här — bara en
  // riktig PNG av rimlig storlek sparas. Byts filen utan en ny PNG-version
  // töms den gamla, så dokumenten aldrig bär en logotyp som inte längre gäller.
  let rasterSaved = false;
  if (meta.value.section === 'logotyper') {
    const raster = form.get('raster');
    if (raster instanceof File && raster.size > 0 && raster.size <= COMM_LOGO_RASTER_MAX_BYTES) {
      const rasterBuf = Buffer.from(await raster.arrayBuffer());
      if (readImageInfo(rasterBuf)?.type === 'png') {
        fd.append('raster', new Blob([rasterBuf], { type: 'image/png' }), 'logotyp.png');
        rasterSaved = true;
      }
    }
    if (!rasterSaved && idRaw) fd.append('raster', '');
  }
  if (!idRaw) {
    fd.append('tenant', user.tenant);
    fd.append('created_by', user.id);
  }

  let recordId = idRaw;
  // PocketBase släpper okända fält tyst (§ 24.4): saknas `backdrop` i schemat
  // sparas logotypen ändå, men visas på ljus yta — säg det i svaret.
  let warning: string | undefined;
  try {
    const rec = await writeWithFallback(pb, (c) =>
      idRaw ? c.collection(COMM_RESOURCES_COLLECTION).update(idRaw, fd) : c.collection(COMM_RESOURCES_COLLECTION).create(fd)
    );
    recordId = String(rec.id);
    const saved = rec as { backdrop?: unknown; album?: unknown; raster?: unknown };
    if (rasterSaved && !saved.raster) {
      warning =
        'Logotypen sparades, men PNG-versionen som dokumenten använder kunde inte sparas — kör migration 1700000231 (Sync PocketBase).';
    } else if (
      meta.value.section === 'logotyper' &&
      !rasterSaved &&
      commLogoNeedsRaster({ mime: fileCheck.mime, size_bytes: file.size, file: filename })
    ) {
      warning =
        'Logotypen sparades, men kunde inte göras om till PNG och används därför inte i dokument. Ladda upp en PNG-version av samma logotyp.';
    } else if (meta.value.backdrop === 'dark' && saved.backdrop !== 'dark') {
      warning =
        'Logotypen sparades, men bakgrundsvalet kunde inte sparas — kör migration 1700000229 (Sync PocketBase).';
    } else if (meta.value.album && saved.album !== meta.value.album) {
      warning = 'Fotot sparades, men albumet kunde inte sparas — kör migration 1700000229 (Sync PocketBase).';
    }
  } catch (err) {
    const status = (err as { status?: number })?.status;
    console.error('[api/kommunikation/resources] upload failed', { tenantId: user.tenant, userId: user.id, status });
    if (status === 404 && !idRaw) {
      return NextResponse.json(
        { error: 'Materialbiblioteket saknas på servern — kör migration 1700000226 (Sync PocketBase).' },
        { status: 503 }
      );
    }
    if (meta.value.section === 'logotyper' && pbFieldErrors(err).section) {
      return NextResponse.json(
        { error: 'Sektionen Logotyper saknas på servern — kör migration 1700000229 (Sync PocketBase).' },
        { status: 503 }
      );
    }
    return NextResponse.json({ error: describePbError(err, 'Kunde inte spara filen.') }, { status: 500 });
  }

  await logAgentAction(pb, {
    actor: { kind: 'user', id: user.id, tenant: user.tenant, roles: user.roles },
    action_type: idRaw ? 'update' : 'create',
    collection: COMM_RESOURCES_COLLECTION,
    record_id: recordId,
    after_value: {
      title: meta.value.title,
      section: meta.value.section,
      section_label: COMM_RESOURCE_SECTION_META[meta.value.section].label,
      badge: meta.value.badge || null,
      has_file: true,
      size_bytes: file.size
    }
  });
  revalidatePath('/kommunikation');
  return NextResponse.json({ ok: true, id: recordId, warning });
}
