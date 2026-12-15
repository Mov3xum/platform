import { HR_IMPORT_COLUMNS } from '@platform/shared';
import { BackLink, EmptyState } from '@/components/hr/ui';
import { HrShell, loadHrPage } from '@/lib/hr/page.server';
import { ImportForm } from './ImportForm';

export const dynamic = 'force-dynamic';

/** Import av personalregistret från Excel eller CSV (CLAUDE.md § 72). Bara HR-ansvariga. */
export default async function HrImportPage() {
  const page = await loadHrPage();
  if (!page.ok) return page.node;
  return (
    <HrShell access={page.access}>
      <div className="space-y-6">
        <BackLink href="/personal/register">Personalregistret</BackLink>
        {page.ctx.isHr ? (
          <ImportForm columns={HR_IMPORT_COLUMNS.map((c) => ({ label: c.label, hint: c.hint }))} />
        ) : (
          <EmptyState icon="lock" title="Bara HR-ansvariga importerar personalregistret" />
        )}
      </div>
    </HrShell>
  );
}
