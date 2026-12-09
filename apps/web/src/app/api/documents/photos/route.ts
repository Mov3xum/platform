import { NextResponse } from 'next/server';
import { getCurrentUser, getServerPb } from '@/lib/auth.server';
import { listBildbankPhotoRefs } from '@/lib/documents/photos.server';

// Bildbankens foton för fotoväljaren i dokumentpanelen (§ 68): id, rubrik,
// album och en miniatyradress per foto. Läser med användarens token, så RLS
// avgör vad som syns (bildbanken är personalens — § 62). Själva bilden
// serveras av Kommunikationsportalens tenant-scopade proxy.

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(): Promise<Response> {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: 'Ej inloggad.' }, { status: 401 });
  const pb = await getServerPb();
  const photos = await listBildbankPhotoRefs(pb, user.tenant);
  return NextResponse.json({ photos }, { headers: { 'Cache-Control': 'private, no-store' } });
}
