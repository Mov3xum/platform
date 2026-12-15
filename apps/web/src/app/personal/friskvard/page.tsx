import { HrShell, loadHrPage } from '@/lib/hr/page.server';
import { loadWellness } from '@/lib/hr/views.server';
import { WellnessWorkspace } from './WellnessWorkspace';

export const dynamic = 'force-dynamic';

/** Friskvård (CLAUDE.md § 72): årets bidrag, kvitton och saldo. */
export default async function WellnessPage({ searchParams }: { searchParams: Promise<{ ny?: string }> }) {
  const page = await loadHrPage();
  if (!page.ok) return page.node;
  const [view, params] = await Promise.all([loadWellness(page.ctx), searchParams]);
  return (
    <HrShell access={page.access}>
      <WellnessWorkspace view={view} focusForm={params.ny === '1'} />
    </HrShell>
  );
}
