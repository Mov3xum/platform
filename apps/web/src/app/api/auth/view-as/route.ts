import { NextResponse, type NextRequest } from 'next/server';
import { getCurrentUser, getServerPb } from '@/lib/auth.server';
import { relativeRedirectInit } from '@/lib/relative-redirect';
import { secureCookieForProto } from '@/lib/session-token';
import {
  ROLE_VIEW_COOKIE,
  cleanRoleViewChoice,
  roleViewCookieOptions,
  serializeRoleView
} from '@/lib/role-switch';

/**
 * Rollväxlaren (CLAUDE.md § 72) — route handler, inte server action.
 *
 * Knappen ligger i sidhuvudet, i root-layouten utanför sidans felgräns, så
 * den följer samma mönster som utloggningen (§ 22.2): en vanlig formulär-POST
 * hit, cookien sätts på servern och svaret är en 303 med relativ `Location`.
 * Det blir en hård navigering, så sidmeny och sida läses om med den nya rollen.
 *
 * Bara ett konto som får växla (`user.roleSwitch`, prövat mot de riktiga
 * rollerna i PocketBase) kommer förbi. Utan det svarar routen 404 — för alla
 * andra finns funktionen inte.
 */

export const dynamic = 'force-dynamic';

function secureFor(req: NextRequest): boolean {
  return secureCookieForProto(req.headers.get('x-forwarded-proto') || req.nextUrl.protocol.replace(':', ''));
}

function notFound(): NextResponse {
  return new NextResponse(null, { status: 404, headers: { 'Cache-Control': 'no-store' } });
}

/** Bolagen att välja bland för rollen bolagsmedlem. Hämtas när väljaren öppnas. */
export async function GET(): Promise<NextResponse> {
  const user = await getCurrentUser();
  if (!user?.roleSwitch) return notFound();

  try {
    const pb = await getServerPb();
    const res = await pb.collection('startups').getList<{ id: string; name?: string; status?: string }>(1, 500, {
      filter: pb.filter('tenant = {:tenant}', { tenant: user.tenant }),
      sort: 'name',
      fields: 'id,name,status'
    });
    return NextResponse.json(
      {
        startups: res.items.map((s) => ({ id: s.id, name: s.name || 'Namnlöst bolag', active: s.status === 'active' })),
        truncated: res.totalItems > res.items.length
      },
      { headers: { 'Cache-Control': 'no-store' } }
    );
  } catch (err) {
    console.error('[role-switch] startup list failed', { status: (err as { status?: number }).status ?? 0 });
    return NextResponse.json(
      { error: 'Bolagen gick inte att hämta. Försök igen.' },
      { status: 502, headers: { 'Cache-Control': 'no-store' } }
    );
  }
}

export async function POST(req: NextRequest): Promise<NextResponse> {
  // Samma skydd som utloggningen: en annan webbplats ska inte kunna byta roll
  // åt den som är inloggad.
  if (req.headers.get('sec-fetch-site') === 'cross-site') {
    return new NextResponse(null, { status: 403 });
  }
  const user = await getCurrentUser();
  if (!user?.roleSwitch) return notFound();

  let form: FormData;
  try {
    form = await req.formData();
  } catch {
    return new NextResponse(null, { status: 400 });
  }
  const role = form.get('role');

  // "admin" (eller tomt) = tillbaka till den egna rollen.
  if (role === 'admin' || role === '' || role === null) {
    const res = new NextResponse(null, relativeRedirectInit('/', 303));
    res.cookies.set(ROLE_VIEW_COOKIE, '', roleViewCookieOptions(secureFor(req), 0));
    console.info('[role-switch] reset');
    return res;
  }

  // Ett val som inte går att tolka eller bekräfta ändrar ingenting: sidan
  // laddas om och väljaren visar fortfarande rollen som gällde.
  const choice = cleanRoleViewChoice(role, form.get('startup'));
  if (!choice) {
    return new NextResponse(null, relativeRedirectInit('/', 303));
  }

  // Bolaget måste finnas i administratörens egen tenant. Samma kontroll görs
  // vid varje sidladdning (auth.server.ts).
  if (choice.startupId) {
    try {
      const pb = await getServerPb();
      const startup = await pb
        .collection('startups')
        .getOne<{ id: string; tenant?: string }>(choice.startupId, { fields: 'id,tenant' });
      if (!startup?.id || startup.tenant !== user.tenant) {
        return new NextResponse(null, relativeRedirectInit('/', 303));
      }
    } catch {
      return new NextResponse(null, relativeRedirectInit('/', 303));
    }
  }

  const res = new NextResponse(null, relativeRedirectInit('/', 303));
  res.cookies.set(ROLE_VIEW_COOKIE, serializeRoleView(choice), roleViewCookieOptions(secureFor(req)));
  // Loggen bär rollen, aldrig vem eller vilket bolag.
  console.info('[role-switch] set', { role: choice.role });
  return res;
}
