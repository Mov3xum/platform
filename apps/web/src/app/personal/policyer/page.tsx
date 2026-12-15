import { HrShell, loadHrPage } from '@/lib/hr/page.server';
import { loadPoliciesView } from '@/lib/hr/flow-views.server';
import { PoliciesWorkspace } from './PoliciesWorkspace';

export const dynamic = 'force-dynamic';

/** Policyer och handbok: det som gäller hos oss, med bekräftelse per version. (CLAUDE.md § 72) */
export default async function PoliciesPage() {
  const page = await loadHrPage();
  if (!page.ok) return page.node;
  const view = await loadPoliciesView(page.ctx);
  return (
    <HrShell access={page.access}>
      <PoliciesWorkspace view={view} />
    </HrShell>
  );
}
