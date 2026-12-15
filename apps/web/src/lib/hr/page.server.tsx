import 'server-only';
import type { ReactNode } from 'react';
import { redirect } from 'next/navigation';
import { requireUser, type SessionUser } from '@/lib/auth.server';
import { canAccessModuleForUser } from '@/lib/rbac';
import { PageShell } from '@/components/PageShell';
import { HrNav } from '@/components/hr/HrNav';
import { EmptyState } from '@/components/hr/ui';
import { visibleHrParts, type HrPartAccess } from './parts';
import { loadHrContext, type HrContext } from './core.server';
import { shellAccess } from './views.server';

/**
 * Personal (CLAUDE.md § 72) — gemensam start för modulens sidor: inloggning,
 * modulen på profilen och lagrets kontext. Kan personaldata inte läsas
 * (saknad superuser, saknat schema) visas orsaken i stället för en krasch.
 */
export async function loadHrPage(): Promise<
  { ok: true; user: SessionUser; ctx: HrContext; access: HrPartAccess } | { ok: false; node: ReactNode }
> {
  const user = await requireUser();
  if (!canAccessModuleForUser(user.roles, 'personal', user.enabledModules)) redirect('/hem');
  const loaded = await loadHrContext({ id: user.id, tenant: user.tenant, roles: user.roles });
  if (!loaded.ok) {
    return {
      ok: false,
      node: (
        <PageShell title="Personal">
          <EmptyState icon="alert" title="Personal går inte att öppna just nu" text={loaded.error} />
        </PageShell>
      )
    };
  }
  return { ok: true, user, ctx: loaded.value, access: await shellAccess(loaded.value) };
}

export function HrShell({
  access,
  meta,
  actions,
  children
}: {
  access: HrPartAccess;
  meta?: ReactNode;
  actions?: ReactNode;
  children: ReactNode;
}) {
  const parts = visibleHrParts(access);
  return (
    <PageShell title="Personal" meta={meta} actions={actions}>
      <div className="mx-auto w-full max-w-[1360px]">
        <HrNav parts={parts} badges={{ godkann: access.approvals ?? 0 }} />
        {children}
      </div>
    </PageShell>
  );
}
