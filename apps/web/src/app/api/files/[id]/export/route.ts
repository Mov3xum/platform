import { NextResponse } from 'next/server';
import { getCurrentUser, getServerPb } from '@/lib/auth.server';
import { checkRateLimit, recordFailure } from '@/lib/rate-limit';
import { relativeRedirectInit } from '@/lib/relative-redirect';
import { isExportFormat } from '@/lib/documents/export';
import { exportDocument } from '@/lib/documents/store.server';

// Export av ett dokument i ett annat format (§ 66):
//
//   GET /api/files/<id>/export?format=pptx|pdf|docx|xlsx
//
// En presentation kan laddas ned som PowerPoint, PDF (bild för bild) eller
// Word; en rapport eller ett brev som PDF eller Word. Filen byggs ur den
// sparade strukturen och lagras inte. `user_files` är STRIKT ägaren-bara:
// lagringen verifierar ägare + tenant, så en export kan bara nå den
// inloggades egna filer. En länk från en annan webbplats skulle ändå köras
// inloggat (SameSite=Lax skickar cookien vid en vanlig navigering) och dra
// av användarens exportkvot — därför avvisas cross-site-anrop uttryckligen.
// Rate-limit per användare: varje export är en rendering på servern.

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 120;

const RATE_WINDOW_MS = 5 * 60 * 1000;
const RATE_MAX = 30;

function fail(error: string, status: number): Response {
  return NextResponse.json({ error }, { status, headers: { 'Cache-Control': 'private, no-store' } });
}

export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }): Promise<Response> {
  if (request.headers.get('sec-fetch-site') === 'cross-site') return fail('Exporten måste startas inifrån plattformen.', 403);
  const user = await getCurrentUser();
  if (!user) return fail('Ej inloggad.', 401);
  const { id } = await params;
  if (!/^[a-z0-9]{15}$/.test(id)) return fail('Dokumentet hittades inte.', 404);
  const format = new URL(request.url).searchParams.get('format');
  if (!isExportFormat(format)) return fail('Okänt format.', 400);

  const key = `doc-export:${user.id}`;
  if ((await checkRateLimit(key, RATE_MAX)).blocked) return fail('För många exporter just nu. Vänta en stund och försök igen.', 429);
  await recordFailure(key, RATE_WINDOW_MS);

  const pb = await getServerPb();
  const out = await exportDocument(pb, user, id, format);
  if (!out.ok) return fail(out.error, out.status);
  // Dokumentets eget format: den lagrade filen, via den vanliga nedladdningen.
  if (out.stored) return new NextResponse(null, relativeRedirectInit(`/api/files/${id}`, 307));

  const ascii = out.filename.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_');
  return new Response(new Uint8Array(out.buffer), {
    status: 200,
    headers: {
      'Content-Type': out.mime,
      'Content-Length': String(out.buffer.length),
      'Content-Disposition': `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(out.filename)}`,
      'Cache-Control': 'private, no-store',
      'X-Content-Type-Options': 'nosniff'
    }
  });
}
