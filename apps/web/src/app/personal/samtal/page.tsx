import { HrShell, loadHrPage } from '@/lib/hr/page.server';
import { loadReviewsView } from '@/lib/hr/flow-views.server';
import { ReviewsWorkspace } from './ReviewsWorkspace';

export const dynamic = 'force-dynamic';

/** Medarbetarsamtal: förberedelse, sammanfattning och bekräftelse. (CLAUDE.md § 72) */
export default async function ReviewsPage() {
  const page = await loadHrPage();
  if (!page.ok) return page.node;
  const view = await loadReviewsView(page.ctx);
  return (
    <HrShell access={page.access}>
      <ReviewsWorkspace view={view} />
    </HrShell>
  );
}
