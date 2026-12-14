import { jsonError, requireRedactionUser } from '@/lib/redaction/http.server';
import { openRedactionFile } from '@/lib/redaction/store.server';

/**
 * Originalet eller den maskade filen (CLAUDE.md § 71). Båda är skyddade filer
 * i PocketBase; åtkomsten avgörs här för varje hämtning. Alltid som bilaga,
 * aldrig cachad, och med en CSP som hindrar att filen körs på appens origin.
 */
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }): Promise<Response> {
  const gate = await requireRedactionUser(request);
  if (!gate.ok) return gate.response;
  const { id } = await params;
  const kind = new URL(request.url).searchParams.get('kind') === 'masked' ? 'masked' : 'original';
  const result = await openRedactionFile(gate.user, id, kind);
  if (!result.ok) return jsonError(result.error, result.status);
  const { response, filename, size } = result.value;
  const ascii = filename.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_');
  const headers = new Headers();
  headers.set('Content-Type', 'application/pdf');
  const len = response.headers.get('content-length') || (size ? String(size) : '');
  if (len) headers.set('Content-Length', len);
  // RFC 5987: även ' ( ) * måste procentkodas i filename*, annars förkastar
  // webbläsaren hela namnet (filnamn med å, ä, ö och parentes).
  const encoded = encodeURIComponent(filename).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
  headers.set('Content-Disposition', `attachment; filename="${ascii}"; filename*=UTF-8''${encoded}`);
  headers.set('Cache-Control', 'private, no-store');
  headers.set('X-Content-Type-Options', 'nosniff');
  headers.set('Content-Security-Policy', "default-src 'none'; sandbox");
  return new Response(response.body, { status: 200, headers });
}
