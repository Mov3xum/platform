import { NextResponse } from 'next/server';
import { getCurrentUser, getServerPb } from '@/lib/auth.server';
import { loadDocumentRefs } from '@/lib/documents/store.server';

// Dokument i chatten (§ 64): färska kort för dokumenten i en tråd. Kortet som
// sparades i tråden bär filnamn och förhandsbild från när dokumentet skapades;
// har det ändrats sedan dess (i panelen eller av chatten) hämtas senaste läget
// här. Bara den inloggades egna filer returneras — okända id:n hoppas över.

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(request: Request): Promise<Response> {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: 'Ej inloggad.' }, { status: 401 });
  let ids: string[] = [];
  try {
    const body = (await request.json()) as { ids?: unknown };
    if (Array.isArray(body.ids)) ids = body.ids.filter((x): x is string => typeof x === 'string').slice(0, 20);
  } catch {
    return NextResponse.json({ error: 'Ogiltig begäran.' }, { status: 400 });
  }
  const pb = await getServerPb();
  const refs = await loadDocumentRefs(pb, user, ids);
  return NextResponse.json({ refs }, { headers: { 'Cache-Control': 'private, no-store' } });
}
