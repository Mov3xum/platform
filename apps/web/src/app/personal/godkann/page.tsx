import { HrShell, loadHrPage } from '@/lib/hr/page.server';
import { loadApprovals } from '@/lib/hr/views.server';
import { ApprovalsWorkspace } from './ApprovalsWorkspace';

export const dynamic = 'force-dynamic';

/** Att godkänna (CLAUDE.md § 72): ledighet och friskvårdskvitton som väntar på den inloggades beslut. */
export default async function ApprovalsPage() {
  const page = await loadHrPage();
  if (!page.ok) return page.node;
  const view = await loadApprovals(page.ctx);
  return (
    <HrShell access={page.access}>
      <ApprovalsWorkspace view={view} />
    </HrShell>
  );
}
