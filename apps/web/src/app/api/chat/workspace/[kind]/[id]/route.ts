import { NextResponse } from 'next/server';
import { isChatWorkItemKind } from '@platform/shared';
import { getCurrentUser, getServerPb } from '@/lib/auth.server';
import { hasRole } from '@/lib/rbac';
import { loadCampaignWorkspace, loadSurveyWorkspace } from '@/lib/chat-workspace/load.server';

// Panelen bredvid chatten (CLAUDE.md § 65): underlaget till ett utskick eller
// en enkät — samma läsväg som postens egen sida under Marknadsverktyget
// (`lib/chat-workspace/load.server.ts`), samma roller (admin/incubator_lead/
// coach), användarens token (RLS § 21) och tenant-kontroll i koden.
// Bara GET: alla ändringar går via de befintliga server-actionerna.

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const MANAGE_ROLES = ['admin', 'incubator_lead', 'coach'] as const;

function json(body: unknown, status = 200): Response {
  return NextResponse.json(body, { status, headers: { 'Cache-Control': 'private, no-store' } });
}

export async function GET(_request: Request, { params }: { params: Promise<{ kind: string; id: string }> }): Promise<Response> {
  const user = await getCurrentUser();
  if (!user) return json({ error: 'Inte inloggad.' }, 401);
  if (!hasRole(user.roles, [...MANAGE_ROLES])) {
    return json({ error: 'Bara admin, inkubatorledning och coacher kan öppna Marknadsverktygets utskick och enkäter.' }, 403);
  }
  const { kind, id } = await params;
  if (!isChatWorkItemKind(kind) || !/^[a-zA-Z0-9_-]{1,64}$/.test(id)) return json({ error: 'Okänd post.' }, 404);

  const pb = await getServerPb();
  const viewer = { tenant: user.tenant, tenantName: user.tenantName, email: user.email, roles: user.roles };
  try {
    if (kind === 'campaign') {
      const data = await loadCampaignWorkspace(pb, viewer, id);
      return data ? json({ kind, data }) : json({ error: 'Utskicket finns inte längre.' }, 404);
    }
    const data = await loadSurveyWorkspace(pb, viewer, id);
    return data ? json({ kind, data }) : json({ error: 'Enkäten finns inte längre.' }, 404);
  } catch (err) {
    console.error('[chat-workspace] load failed', { kind, status: (err as { status?: number } | null)?.status });
    return json({ error: 'Kunde inte läsa posten.' }, 500);
  }
}
