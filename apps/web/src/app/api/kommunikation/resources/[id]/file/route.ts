import { NextResponse } from 'next/server';
import { getCurrentUser, getServerPb } from '@/lib/auth.server';
import { getServerPbUrl } from '@/lib/pb-url';
import { canAccessModuleForUser, hasRole } from '@/lib/rbac';
import { COMM_READ_ROLES, isRecordId } from '@platform/shared';
import { COMM_RESOURCES_COLLECTION, getCommResource } from '@/lib/communication/data';

/**
 * Tenant-scopad proxy för Kommunikationsportalens material (§ 62). Filfältet
 * är `protected` (kräver fil-token), så en gissad URL ger inget — åtkomsten
 * avgörs här: inloggad staff/observer i samma tenant med modulen påslagen.
 * Alltid som NEDLADDNING (Content-Disposition: attachment) + nosniff, så en
 * uppladdad SVG aldrig körs på appens origin. Strömmas server-side.
 */
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** Miniatyrstorleken — MÅSTE finnas i fältets `thumbs` (migration 1700000229). */
const THUMB = '640x0';
/** Format PocketBase kan skala ned; övriga (SVG m.fl.) serveras som original. */
const THUMBABLE = new Set(['image/jpeg', 'image/png', 'image/webp']);

export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }): Promise<Response> {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: 'Ej inloggad.' }, { status: 401 });
  if (
    !hasRole(user.roles, [...COMM_READ_ROLES]) ||
    !canAccessModuleForUser(user.roles, 'kommunikation', user.enabledModules)
  ) {
    return NextResponse.json({ error: 'Åtkomst nekad.' }, { status: 403 });
  }
  const { id } = await params;
  if (!isRecordId(id)) return NextResponse.json({ error: 'Ogiltigt material.' }, { status: 400 });

  const pb = await getServerPb();
  const doc = await getCommResource(pb, user.tenant, id);
  if (!doc) return NextResponse.json({ error: 'Materialet hittades inte.' }, { status: 404 });
  if (!doc.file) return NextResponse.json({ error: 'Materialet saknar fil.' }, { status: 404 });

  try {
    const token = await pb.files.getToken();
    const base = getServerPbUrl().replace(/\/$/, '');
    // `?thumb=1` ⇒ galleriets miniatyr (bildbanken, logotyper). Saknas storleken
    // i schemat svarar PocketBase med originalet — galleriet fungerar ändå.
    const wantsThumb = new URL(request.url).searchParams.get('thumb') === '1' && THUMBABLE.has(doc.mime);
    const upstream =
      `${base}/api/files/${COMM_RESOURCES_COLLECTION}/${doc.id}/${encodeURIComponent(doc.file)}?token=${encodeURIComponent(token)}` +
      (wantsThumb ? `&thumb=${THUMB}` : '');
    const res = await fetch(upstream, { cache: 'no-store' });
    if (!res.ok || !res.body) return NextResponse.json({ error: 'Kunde inte hämta filen.' }, { status: 502 });
    const original = doc.filename || doc.file;
    const ascii = original.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_');
    const headers = new Headers();
    headers.set('Content-Type', doc.mime || 'application/octet-stream');
    const len = res.headers.get('content-length');
    if (len) headers.set('Content-Length', len);
    headers.set('Content-Disposition', `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(original)}`);
    // Miniatyrer får ligga i webbläsarens privata cache en stund (URL:en bär
    // postens `updated`, så ett bytt foto får en ny adress); original aldrig.
    headers.set('Cache-Control', wantsThumb ? 'private, max-age=3600' : 'private, no-store');
    headers.set('X-Content-Type-Options', 'nosniff');
    headers.set('Content-Security-Policy', "default-src 'none'; sandbox");
    return new Response(res.body, { status: 200, headers });
  } catch (err) {
    console.error('[api/kommunikation/resources] download failed', {
      tenantId: user.tenant,
      resourceId: id,
      message: err instanceof Error ? err.message : String(err ?? '')
    });
    return NextResponse.json({ error: 'Kunde inte hämta filen.' }, { status: 500 });
  }
}
