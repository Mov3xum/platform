import { redirect } from 'next/navigation';
import { getServerPb, requireUser } from '@/lib/auth.server';
import { canRunTool, hasRole } from '@/lib/rbac';
import {
  type DashboardAgent,
  type DashboardConnector,
  type DashboardActivity
} from '@/components/DashboardChat';
import ChattWorkspace from './ChattWorkspace';
import { listThreadsAction } from '@/lib/actions/chat-threads';
import { PageShell } from '@/components/PageShell';
import { getBuiltin } from '@/lib/ai/builtins';
import { listActiveConnectors } from '@/lib/ai/connectors';
import { loadPersonalActivityFeed } from '@/lib/feed/activity-feed';
import { parseChatDeepLink, swedishGreeting } from '@platform/shared';
import { ensureModelCatalog } from '@/lib/ai/model-catalog.server';
import { getCommAgent } from '@/lib/communication/agents';

interface ToolRow {
  id: string;
  key?: string;
  name: string;
  category: string;
  description?: string;
  active?: boolean;
  roles_allowed?: string[];
  requires_startup?: boolean;
}

interface RunRow {
  id: string;
  tool: string;
  created: string;
}

interface PinnedConnectorRow {
  id: string;
  connector_kind: 'builtin' | 'mcp';
  connector_id: string;
  label?: string;
}

export default async function ChattPage({
  searchParams
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const user = await requireUser();
  // Länk från t.ex. Kommunikationsportalen (§ 62): `?agent=<id>&q=<fråga>`
  // väljer agenten och fyller rutan — frågan skickas aldrig automatiskt.
  const deepLink = parseChatDeepLink(await searchParams);

  const isStaff = hasRole(user.roles, ['admin', 'incubator_lead', 'coach', 'mentor']);
  if (!isStaff && hasRole(user.roles, ['startup_member'])) {
    // Bolagsmedlemmens hemvy är "Min översikt" (CLAUDE.md § 22).
    redirect('/min-oversikt');
  }
  if (!isStaff) {
    // Chatten är bara för Movexum-personal (trådarna kräver det och kastade
    // annars "Åtkomst nekad"). Partner och observatör — som `/hem` skickar
    // hit — landar på Mina uppgifter, som alla roller har.
    redirect('/inkorg');
  }

  const pb = await getServerPb();

  const [toolsRes, runsRes, pinnedRes, feedRes] = await Promise.allSettled([
    pb.collection('tools').getList<ToolRow>(1, 50, {
      filter: pb.filter('tenant = {:tenant} && active = true', { tenant: user.tenant }),
      sort: 'name'
    }),
    pb.collection('tool_runs').getList<RunRow>(1, 200, {
      filter: pb.filter('tenant = {:tenant} && triggered_by = {:userId}', {
        tenant: user.tenant,
        userId: user.id
      }),
      sort: '-created',
      fields: 'id,tool,created'
    }),
    pb.collection('user_mistral_connectors').getList<PinnedConnectorRow>(1, 6, {
      filter: pb.filter('user = {:userId} && status = "active" && is_pinned = true', {
        userId: user.id
      }),
      fields: 'id,connector_kind,connector_id,label'
    }),
    // Den PERSONLIGA loggen (§ 32): allt den inloggade gjort och dragits in i
    // (uppdragsteam, uppgifter, filer, dokument, inlägg …). Portföljbred feed
    // finns på `/hem` (Bolagsnytt) och `/aktivitet`.
    loadPersonalActivityFeed(pb, user.tenant, user.id, 60)
  ]);

  const tools = toolsRes.status === 'fulfilled' ? toolsRes.value.items : [];
  const runs = runsRes.status === 'fulfilled' ? runsRes.value.items : [];
  const pinnedRows = pinnedRes.status === 'fulfilled' ? pinnedRes.value.items : [];
  const activities: DashboardActivity[] = feedRes.status === 'fulfilled' ? feedRes.value : [];

  // För MCP-connectors slår vi upp namn + beskrivning från Mistral så
  // chip-titeln matchar /integrationer-vyn. Fail-soft: om Mistral-listan
  // är otillgänglig faller vi tillbaka till cachad label.
  const mcpDetails = pinnedRows.some((r) => r.connector_kind === 'mcp')
    ? await listActiveConnectors().catch(() => [])
    : [];
  const mcpByName = new Map(mcpDetails.map((c) => [c.id, c]));

  const connectors: DashboardConnector[] = pinnedRows.map((row) => {
    if (row.connector_kind === 'builtin') {
      const meta = getBuiltin(row.connector_id);
      return {
        kind: 'builtin',
        id: row.connector_id,
        name: meta?.label || row.label || row.connector_id,
        blurb: meta?.blurb
      };
    }
    const m = mcpByName.get(row.connector_id);
    return {
      kind: 'mcp',
      id: row.connector_id,
      name: m?.name || row.label || row.connector_id,
      blurb: m?.description
    };
  });

  const runCount = new Map<string, number>();
  for (const r of runs) runCount.set(r.tool, (runCount.get(r.tool) || 0) + 1);

  const toAgent = (t: ToolRow): DashboardAgent => ({
    id: t.id,
    name: t.name,
    description: t.description,
    category: t.category,
    runs: runCount.get(t.id) || 0,
    // Kommunikationsportalens agenter bär skrivhjälp (§ 62.7): vad frågan bör
    // innehålla och exempel. Slås upp på agentens nyckel — ren presentation.
    promptGuide: t.key ? getCommAgent(t.key)?.guide : undefined
  });
  const isChatAgent = (t: ToolRow) => t.category === 'ai_per_startup' || t.category === 'ai_system_wide';
  const agents: DashboardAgent[] = tools
    .filter(isChatAgent)
    .map(toAgent)
    .sort((a, b) => (b.runs || 0) - (a.runs || 0))
    .slice(0, 9);

  // Den länkade agenten måste finnas i tenanten (listan är tenant-filtrerad
  // och RLS-läst), vara en chattagent och få köras av användaren (§ 9.5).
  // Annars öppnas chatten utan agent — aldrig ett fel.
  let initialAgentId: string | null = null;
  if (deepLink.agentId) {
    const linked = tools.find((t) => t.id === deepLink.agentId);
    if (
      linked &&
      isChatAgent(linked) &&
      canRunTool(user.roles, {
        active: linked.active !== false,
        roles_allowed: (linked.roles_allowed || []) as never,
        requires_startup: Boolean(linked.requires_startup)
      })
    ) {
      initialAgentId = linked.id;
      if (!agents.some((a) => a.id === linked.id)) agents.unshift(toAgent(linked));
    }
  }

  const firstName = user.name.split(' ')[0] || user.email;
  // Hälsningen följer svensk tid (Europe/Stockholm), inte serverns UTC-klocka.
  const hello = `${swedishGreeting()}, ${firstName}.`;

  const initialThreads = await listThreadsAction();
  // Modellväljarens lista följer Mistrals egen modellista (§ 9.9).
  const { models } = await ensureModelCatalog();

  return (
    <PageShell title="" scroll={false} noPad>
      <ChattWorkspace
        greeting={hello}
        assistantName={user.assistantName}
        agents={agents}
        connectors={connectors}
        activities={activities}
        userRoles={user.roles}
        initialThreads={initialThreads}
        models={models}
        initialAgentId={initialAgentId}
        initialPrompt={deepLink.prompt}
      />
    </PageShell>
  );
}
