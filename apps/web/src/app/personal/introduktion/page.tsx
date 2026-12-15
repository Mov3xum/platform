import { HrShell, loadHrPage } from '@/lib/hr/page.server';
import { loadChecklistsView } from '@/lib/hr/flow-views.server';
import { ChecklistsWorkspace } from './ChecklistsWorkspace';

export const dynamic = 'force-dynamic';

/** Introduktion och avslut: checklistor med vem som gör vad. (CLAUDE.md § 72) */
export default async function ChecklistsPage() {
  const page = await loadHrPage();
  if (!page.ok) return page.node;
  const view = await loadChecklistsView(page.ctx);
  return (
    <HrShell access={page.access}>
      <ChecklistsWorkspace view={view} />
    </HrShell>
  );
}
