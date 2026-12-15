import { isAbsenceKind } from '@platform/shared';
import { HrShell, loadHrPage } from '@/lib/hr/page.server';
import { loadLeave } from '@/lib/hr/views.server';
import { LeaveWorkspace } from './LeaveWorkspace';

export const dynamic = 'force-dynamic';

/** Ledighet och frånvaro (CLAUDE.md § 72): saldo, ansökan/anmälan och egna poster. */
export default async function LeavePage({ searchParams }: { searchParams: Promise<{ ny?: string }> }) {
  const page = await loadHrPage();
  if (!page.ok) return page.node;
  const [view, params] = await Promise.all([loadLeave(page.ctx), searchParams]);
  return (
    <HrShell access={page.access}>
      <LeaveWorkspace view={view} initialKind={isAbsenceKind(params.ny) ? params.ny : null} />
    </HrShell>
  );
}
