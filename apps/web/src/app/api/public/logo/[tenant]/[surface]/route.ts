import { NextResponse } from 'next/server';
import { loadBrandLogos, resolveLogoTenant } from '@/lib/documents/logos.server';

// Organisationens logotyp som bild (§ 66) — för mejl, inloggningen, publika
// sidor och sidmenyn. Publik: en logotyp är organisationens ansikte utåt och
// står redan i varje mejl och dokument som lämnar plattformen.
//
//   GET /api/public/logo/<tenant-id | default>/<light | dark>[-<version>]
//
// `default` är tenanten som /login visar. Svaret är ALLTID en bild: den
// uppladdade logotypen (Kommunikationsportalen, annars Inställningar →
// Utseende), annars plattformens inbyggda bild. Formatet läses ur filens
// innehåll (PNG/JPEG) och skickas med nosniff — en uppladdad SVG serveras
// aldrig härifrån. Adressen är densamma för alla mottagare av ett mejl och
// ingenting loggas per hämtning: bilden är ingen spårningspixel (§ 55.5).
//
// Ingen rate-limit per IP — mejlklienter hämtar bilden via delade proxyer
// (Gmail, Outlook), och en gräns per adress skulle släcka logotypen i mejlen.
// I stället är kostnaden per hämtning begränsad: urvalet hålls i minnet en
// minut per tenant, listan över vilka tenants som finns och vilken som är
// `default` likaså, och ett id som inte finns ger den inbyggda bilden utan
// någon databasfråga.

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(
  _request: Request,
  { params }: { params: Promise<{ tenant: string; surface: string }> }
): Promise<Response> {
  const { tenant: segment, surface: surfaceSegment } = await params;
  // `light` / `dark`, ev. följt av `-<version>` (bara för cachen — läses inte).
  const match = /^(light|dark)(-[a-z0-9-]{1,80})?$/.exec(surfaceSegment);
  if (!match) return NextResponse.json({ error: 'Okänd yta.' }, { status: 404 });
  const rawSurface = match[1] as 'light' | 'dark';
  const tenant = await resolveLogoTenant(segment);
  if (tenant === null) return NextResponse.json({ error: 'Okänd organisation.' }, { status: 404 });
  const brand = await loadBrandLogos(tenant);
  const logo = brand.logos[rawSurface];
  if (!logo) return NextResponse.json({ error: 'Ingen logotyp finns.' }, { status: 404 });
  return new Response(new Uint8Array(logo.data), {
    status: 200,
    headers: {
      'Content-Type': logo.type === 'png' ? 'image/png' : 'image/jpeg',
      'Content-Length': String(logo.data.length),
      // Med version i adressen byts adressen när logotypen byts; utan
      // version (standardadressen i <Logo />) hålls bilden bara fem minuter.
      'Cache-Control': match[2] ? 'public, max-age=3600' : 'public, max-age=300',
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "default-src 'none'; sandbox"
    }
  });
}
