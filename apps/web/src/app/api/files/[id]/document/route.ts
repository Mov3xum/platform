import { NextResponse } from 'next/server';
import { getCurrentUser, getServerPb } from '@/lib/auth.server';
import { checkRateLimit, recordFailure } from '@/lib/rate-limit';
import { validateDocumentSpec } from '@/lib/documents/validate';
import {
  loadDocumentState,
  restoreDocumentVersion,
  saveDocumentRevision
} from '@/lib/documents/store.server';

// Dokument i chatten (§ 64): dokumentpanelens läs- och skrivväg.
//
//   GET   → dokumentets struktur, version och versionslista
//   PUT   → spara en ändrad struktur (filen byggs om på servern)
//   POST  → återställ en tidigare version
//
// Route handler (inte server action) så panelen fungerar även i en flik som
// laddades före en deploy (§ 17.8). `user_files` är STRIKT ägaren-bara:
// lagringen verifierar ägare + tenant för varje anrop. Auth-cookien är
// SameSite=Lax, så en cross-site-begäran saknar cookie (CSRF, § 17.8).
// Klienten är aldrig gränsen: strukturen valideras här med samma validator
// som när chatten skapar ett dokument.

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const RATE_WINDOW_MS = 5 * 60 * 1000;
const RATE_MAX_SAVES = 60;
const MAX_BODY_BYTES = 1_500_000;

function fail(error: string, status: number): Response {
  return NextResponse.json({ error }, { status, headers: { 'Cache-Control': 'private, no-store' } });
}

async function limited(userId: string): Promise<Response | null> {
  const key = `doc-save:${userId}`;
  const state = await checkRateLimit(key, RATE_MAX_SAVES);
  if (state.blocked) return fail('För många ändringar just nu. Vänta en stund och försök igen.', 429);
  await recordFailure(key, RATE_WINDOW_MS);
  return null;
}

const TOO_LARGE = Symbol('too-large');

async function readJson(request: Request): Promise<Record<string, unknown> | typeof TOO_LARGE | null> {
  try {
    const text = await request.text();
    if (text.length > MAX_BODY_BYTES) return TOO_LARGE;
    const body = JSON.parse(text) as unknown;
    return body && typeof body === 'object' ? (body as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

export async function GET(
  _request: Request,
  { params }: { params: Promise<{ id: string }> }
): Promise<Response> {
  const user = await getCurrentUser();
  if (!user) return fail('Ej inloggad.', 401);
  const { id } = await params;
  const pb = await getServerPb();
  const state = await loadDocumentState(pb, user, id);
  if (!state) return fail('Dokumentet hittades inte.', 404);
  return NextResponse.json(state, { headers: { 'Cache-Control': 'private, no-store' } });
}

export async function PUT(
  request: Request,
  { params }: { params: Promise<{ id: string }> }
): Promise<Response> {
  const user = await getCurrentUser();
  if (!user) return fail('Ej inloggad.', 401);
  const blocked = await limited(user.id);
  if (blocked) return blocked;

  const body = await readJson(request);
  if (body === TOO_LARGE) return fail('Dokumentet är för stort för att sparas härifrån. Dela upp det i mindre dokument.', 413);
  if (!body) return fail('Ogiltig begäran.', 400);
  const v = validateDocumentSpec(body.spec);
  if (!v.ok) return fail(v.error, 400);
  const baseRev = Number(body.baseRev);

  const { id } = await params;
  const pb = await getServerPb();
  const res = await saveDocumentRevision(pb, user, id, v.spec, 'user', {
    baseRev: Number.isInteger(baseRev) && baseRev > 0 ? baseRev : undefined
  });
  if (!res.ok) return fail(res.error, res.status);
  return NextResponse.json({ state: res.state, ref: res.ref }, { headers: { 'Cache-Control': 'private, no-store' } });
}

export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string }> }
): Promise<Response> {
  const user = await getCurrentUser();
  if (!user) return fail('Ej inloggad.', 401);
  const blocked = await limited(user.id);
  if (blocked) return blocked;

  const body = await readJson(request);
  const rev = Number(body && body !== TOO_LARGE ? body.restoreRev : NaN);
  if (!Number.isInteger(rev) || rev < 1) return fail('Ogiltig version.', 400);

  const { id } = await params;
  const pb = await getServerPb();
  const res = await restoreDocumentVersion(pb, user, id, rev);
  if (!res.ok) return fail(res.error, res.status);
  return NextResponse.json({ state: res.state, ref: res.ref }, { headers: { 'Cache-Control': 'private, no-store' } });
}
