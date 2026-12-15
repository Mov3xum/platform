import { HrShell, loadHrPage } from '@/lib/hr/page.server';
import { loadDocumentsView } from '@/lib/hr/flow-views.server';
import { DocumentsWorkspace } from './DocumentsWorkspace';

export const dynamic = 'force-dynamic';

/** Personaldokument: anställningsavtal och intyg, med signering. (CLAUDE.md § 72) */
export default async function DocumentsPage() {
  const page = await loadHrPage();
  if (!page.ok) return page.node;
  const view = await loadDocumentsView(page.ctx);
  return (
    <HrShell access={page.access}>
      <DocumentsWorkspace view={view} />
    </HrShell>
  );
}
