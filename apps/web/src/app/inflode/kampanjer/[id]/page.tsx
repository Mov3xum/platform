import { notFound, redirect } from 'next/navigation';
import { getServerPb, requireUser } from '@/lib/auth.server';
import { hasRole } from '@/lib/rbac';
import { PageShell } from '@/components/PageShell';
import { loadCampaignWorkspace } from '@/lib/chat-workspace/load.server';
import { buildInflodeTabs } from '../../_tabs';
import { CampaignEditor } from './CampaignEditor';
import { CampaignStats } from './CampaignStats';

export const dynamic = 'force-dynamic';

const MANAGE_ROLES = ['admin', 'incubator_lead', 'coach'] as const;

/**
 * En kampanj (CLAUDE.md § 55): utkast och schemalagda öppnas i editorn med
 * förhandsgranskning; skickade visar statistiken (levererat, studsar,
 * klagomål, klick per länk, avregistreringar) med mottagarna per status —
 * namn och organisation, aldrig e-postadresser (bara hashar lagras).
 * Underlaget läses av `loadCampaignWorkspace`, som även panelen bredvid
 * chatten använder (§ 65).
 */
export default async function CampaignPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const user = await requireUser();
  if (!hasRole(user.roles, [...MANAGE_ROLES])) redirect('/inflode');
  const pb = await getServerPb();
  const data = await loadCampaignWorkspace(pb, { tenant: user.tenant, tenantName: user.tenantName, email: user.email }, id);
  if (!data) notFound();
  const { campaign } = data;

  if (data.mode === 'stats') {
    return (
      <PageShell title={campaign.title || campaign.subject || 'Kampanj'} tabs={buildInflodeTabs()} activeTabId="kampanjer">
        <CampaignStats campaign={campaign} recipients={data.recipients} />
      </PageShell>
    );
  }

  return (
    <PageShell title={campaign.is_template ? `Mall: ${campaign.title}` : campaign.title || 'Kampanj'} tabs={buildInflodeTabs()} activeTabId="kampanjer">
      <CampaignEditor
        campaign={campaign}
        staff={data.staff}
        events={data.events}
        surveys={data.surveys}
        orgName={data.orgName}
        replyToConfigured={data.replyToConfigured}
        logo={data.logo}
        meEmail={data.meEmail}
      />
    </PageShell>
  );
}
