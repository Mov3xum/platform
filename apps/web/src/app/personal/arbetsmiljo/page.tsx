import { HrShell, loadHrPage } from '@/lib/hr/page.server';
import { loadWorkEnvView } from '@/lib/hr/flow-views.server';
import { WorkEnvWorkspace } from './WorkEnvWorkspace';

export const dynamic = 'force-dynamic';

/** Arbetsmiljö: tillbud, olyckor, risker och förbättringsförslag. (CLAUDE.md § 72) */
export default async function WorkEnvPage() {
  const page = await loadHrPage();
  if (!page.ok) return page.node;
  const view = await loadWorkEnvView(page.ctx);
  return (
    <HrShell access={page.access}>
      <WorkEnvWorkspace view={view} />
    </HrShell>
  );
}
