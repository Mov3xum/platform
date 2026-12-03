import { NextResponse } from 'next/server';
import { revalidatePath } from 'next/cache';
import { getCurrentUser, getServerPb } from '@/lib/auth.server';
import { canAccessModuleForUser, hasRole } from '@/lib/rbac';
import { checkRateLimit, recordFailure } from '@/lib/rate-limit';
import { describePbError } from '@/lib/pb-error';
import { writeWithFallback } from '@/lib/core/write/helpers';
import { logAgentAction } from '@/lib/core/write/audit';
import { readImageInfo } from '@/lib/documents/image-size';
import { COMM_RESOURCES_COLLECTION, getCommResource } from '@/lib/communication/data';
import { COMM_LOGO_RASTER_MAX_BYTES, COMM_MANAGE_ROLES, COMM_RESOURCE_SECTION_META, isRecordId } from '@platform/shared';

/**
 * Logotyper i dokument (CLAUDE.md § 66) — sparar PNG-versionen av en redan
 * uppladdad logotyp. Webbläsaren ritar om logotypen (SVG/WEBP) till PNG och
 * skickar den hit; originalfilen rörs inte.
 *
 * RBAC som uppladdningen: admin/incubator_lead/coach med modulen påslagen.
 * Logotypen tenant-verifieras och måste ligga under Logotyper. Innehållet
 * prövas: bara en riktig PNG av rimlig storlek sparas. Rate-limit per
 * användare. Loggar är PII-fria (status/id). Riskklass n/a.
 */
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const PER_WINDOW = 200;
const WINDOW_MS = 10 * 60 * 1000;

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }): Promise<Response> {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: 'Ej inloggad.' }, { status: 401 });
  if (
    !canAccessModuleForUser(user.roles, 'kommunikation', user.enabledModules) ||
    !hasRole(user.roles, [...COMM_MANAGE_ROLES])
  ) {
    return NextResponse.json({ error: 'Bara administratörer, inkubatorledning och coacher kan ändra logotyper.' }, { status: 403 });
  }
  const rateKey = `comm-logo-raster:${user.id}`;
  if ((await checkRateLimit(rateKey, PER_WINDOW)).blocked) {
    return NextResponse.json({ error: 'För många ändringar — vänta en stund.' }, { status: 429 });
  }
  await recordFailure(rateKey, WINDOW_MS);

  const { id } = await params;
  if (!isRecordId(id)) return NextResponse.json({ error: 'Ogiltig logotyp.' }, { status: 400 });

  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    return NextResponse.json({ error: 'Kunde inte läsa bilden.' }, { status: 400 });
  }
  const raster = form.get('raster');
  if (!(raster instanceof File) || raster.size === 0) return NextResponse.json({ error: 'Ingen bild skickades.' }, { status: 400 });
  if (raster.size > COMM_LOGO_RASTER_MAX_BYTES) return NextResponse.json({ error: 'PNG-versionen är för stor.' }, { status: 400 });
  const buffer = Buffer.from(await raster.arrayBuffer());
  if (readImageInfo(buffer)?.type !== 'png') return NextResponse.json({ error: 'PNG-versionen måste vara en PNG-bild.' }, { status: 400 });

  const pb = await getServerPb();
  const row = await getCommResource(pb, user.tenant, id);
  if (!row || row.section !== 'logotyper') return NextResponse.json({ error: 'Logotypen hittades inte.' }, { status: 404 });

  try {
    const rec = (await writeWithFallback(pb, (c) => {
      // Ny FormData per försök — den återanvänds inte mellan klienter.
      const fd = new FormData();
      fd.append('raster', new Blob([buffer], { type: 'image/png' }), 'logotyp.png');
      fd.append('updated_by', user.id);
      return c.collection(COMM_RESOURCES_COLLECTION).update(id, fd);
    })) as { raster?: unknown };
    if (!rec.raster) {
      return NextResponse.json(
        { error: 'PNG-versionen kunde inte sparas — fältet saknas på servern. Kör migration 1700000231 (Sync PocketBase).' },
        { status: 503 }
      );
    }
  } catch (err) {
    console.error('[api/kommunikation/resources/raster] save failed', {
      tenantId: user.tenant,
      userId: user.id,
      status: (err as { status?: number })?.status
    });
    return NextResponse.json({ error: describePbError(err, 'Kunde inte spara PNG-versionen.') }, { status: 500 });
  }

  await logAgentAction(pb, {
    actor: { kind: 'user', id: user.id, tenant: user.tenant, roles: user.roles },
    action_type: 'update',
    collection: COMM_RESOURCES_COLLECTION,
    record_id: id,
    field: 'raster',
    after_value: {
      title: row.title,
      section: row.section,
      section_label: COMM_RESOURCE_SECTION_META[row.section].label,
      png_version: true,
      size_bytes: buffer.length
    }
  });
  revalidatePath('/kommunikation');
  return NextResponse.json({ ok: true });
}
