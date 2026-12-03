import { NextResponse } from 'next/server';
import { getCurrentUser, getServerPb } from '@/lib/auth.server';
import { loadDocumentLogos } from '@/lib/documents/logos.server';

// Logotypen som dokumentpanelen visar (§ 66) — exakt den bild som bäddas in
// i filen: tenantens uppladdade logotyp ur Kommunikationsportalen, annars
// plattformens inbyggda bild. `?yta=light|dark` väljer logotypen för ljus
// respektive mörk yta.
//
// Läser med användarens token; ser användaren inga rader (bolagsmedlem,
// partner — portalens material är personalens) läses urvalet med superusern,
// tenant-filtrerat i koden. Bara bildens bytes lämnar funktionen, och det är
// samma logotyp som den publika adressen redan visar. Svaret är alltid en PNG eller
// JPEG vars format lästs ur filens innehåll, med nosniff — en uppladdad SVG
// serveras aldrig härifrån. `v` i adressen byts när logotypen byts, så svaret
// får ligga i webbläsarens privata cache.

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(request: Request): Promise<Response> {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: 'Ej inloggad.' }, { status: 401 });
  const surface = new URL(request.url).searchParams.get('yta') === 'dark' ? 'dark' : 'light';
  const pb = await getServerPb();
  const brand = await loadDocumentLogos(pb, user.tenant);
  const logo = brand.logos[surface];
  if (!logo) return NextResponse.json({ error: 'Ingen logotyp finns.' }, { status: 404 });
  return new Response(new Uint8Array(logo.data), {
    status: 200,
    headers: {
      'Content-Type': logo.type === 'png' ? 'image/png' : 'image/jpeg',
      'Content-Length': String(logo.data.length),
      'Cache-Control': 'private, max-age=600',
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "default-src 'none'; sandbox"
    }
  });
}
