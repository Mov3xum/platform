import { EmptyState } from '@/components/hr/ui';
import { HrShell, loadHrPage } from '@/lib/hr/page.server';
import { loadSettingsView } from '@/lib/hr/views.server';
import { SettingsForm } from './SettingsForm';

export const dynamic = 'force-dynamic';

/** Inställningar för Personal (CLAUDE.md § 72): HR-ansvariga och ledningen. */
export default async function HrSettingsPage() {
  const page = await loadHrPage();
  if (!page.ok) return page.node;
  const view = loadSettingsView(page.ctx);
  const access = page.access;
  return (
    <HrShell access={access}>
      {view ? (
        <SettingsForm settings={view.settings} people={view.people} isHr={view.access.isHr} />
      ) : (
        <EmptyState icon="lock" title="Bara HR-ansvariga och ledningen ändrar inställningarna" />
      )}
    </HrShell>
  );
}
