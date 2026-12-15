import { getServerPb } from '@/lib/auth.server';
import { getServerPbUrl } from '@/lib/pb-url';
import { FEEDBACK_ITEMS } from '@/lib/feedback/data';
import { feedbackJson, requireFeedbackUser } from '@/lib/feedback/http.server';
import { feedbackSuperuser, loadFeedbackItem } from '@/lib/feedback/write.server';
import { feedbackAttachmentLabel, feedbackAttachmentMime, isFeedbackAttachmentName } from '@platform/shared';

/**
 * GET /api/onskemal/<id>/attachments/<fil> — en bilaga på ett kort
 * (CLAUDE.md § 49). Filfältet är skyddat i PocketBase; åtkomsten avgörs här:
 * inloggad, modulen påslagen, kortet i den egna tenanten och filen en av
 * kortets bilagor. `?thumb=1` ger miniatyren av en bild.
 *
 * Bilder (PNG, JPEG, WEBP, GIF) visas i webbläsaren, allt annat laddas ned.
 * Typen sätts ur filändelsen, aldrig ur filens innehåll, och svaret bär
 * nosniff — en uppladdad fil tolkas aldrig som en sida på appens adress.
 * (Middleware:n sätter sin egen Content-Security-Policy på svaret; skyddet
 * här hänger därför på typen och nosniff, inte på en egen policy.)
 */
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** MÅSTE finnas i fältets `thumbs` (migration 1700000239). */
const THUMB = '480x0';
const THUMBABLE = new Set(['image/png', 'image/jpeg', 'image/gif']);
const INLINE = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif']);

export async function GET(
  request: Request,
  { params }: { params: Promise<{ id: string; filename: string }> }
): Promise<Response> {
  const gate = await requireFeedbackUser(request);
  if (!gate.ok) return gate.response;
  const { user } = gate;
  const { id, filename } = await params;
  if (!isFeedbackAttachmentName(filename)) return feedbackJson({ error: 'Bilagan hittades inte.' }, 404);

  const pb = await getServerPb();
  const item = await loadFeedbackItem(pb, user, id);
  if (!item || !item.attachments.includes(filename)) return feedbackJson({ error: 'Bilagan hittades inte.' }, 404);

  const mime = feedbackAttachmentMime(filename) ?? 'application/octet-stream';
  const wantsThumb = new URL(request.url).searchParams.get('thumb') === '1' && THUMBABLE.has(mime);
  const base = getServerPbUrl().replace(/\/$/, '');
  const fetchWith = async (client: typeof pb): Promise<Response | null> => {
    try {
      const token = await client.files.getToken();
      const url =
        `${base}/api/files/${FEEDBACK_ITEMS}/${encodeURIComponent(item.id)}/${encodeURIComponent(filename)}` +
        `?token=${encodeURIComponent(token)}${wantsThumb ? `&thumb=${THUMB}` : ''}`;
      const res = await fetch(url, { cache: 'no-store' });
      return res.ok && res.body ? res : null;
    } catch {
      return null;
    }
  };

  // Användarens egen token först. Åtkomsten är redan prövad ovan, så
  // superusern får hämta filen om PocketBase nekar läsregeln (§ 21.3).
  let upstream = await fetchWith(pb);
  if (!upstream) {
    const su = await feedbackSuperuser();
    if (su) upstream = await fetchWith(su);
  }
  if (!upstream || !upstream.body) {
    console.error('[api/onskemal/attachments] kunde inte hämta filen', { tenantId: user.tenant, itemId: item.id });
    return feedbackJson({ error: 'Kunde inte hämta filen.' }, 502);
  }

  const label = feedbackAttachmentLabel(filename);
  const headers = new Headers();
  headers.set('Content-Type', mime);
  const len = upstream.headers.get('content-length');
  if (len) headers.set('Content-Length', len);
  headers.set('Content-Disposition', `${INLINE.has(mime) ? 'inline' : 'attachment'}; filename="${label}"`);
  // Filnamnet är unikt per uppladdning, så webbläsaren får behålla filen en stund.
  headers.set('Cache-Control', 'private, max-age=3600');
  headers.set('X-Content-Type-Options', 'nosniff');
  return new Response(upstream.body, { status: 200, headers });
}
