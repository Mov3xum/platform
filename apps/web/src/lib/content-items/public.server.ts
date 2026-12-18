import 'server-only';
import { validateContentTipInput } from '@platform/shared';
import { getSuperuserPb } from '@/lib/integrations/credentials';
import { CONTENT_ITEMS, CONTENT_MIGRATION_HINT } from './data';
import { notifyEditors } from '@/lib/core/write/content-items';

/**
 * Den publika tipssidan /tips/<tenant-slug> (CLAUDE.md § 74) — partners,
 * alumner och andra utanför plattformen tipsar nyhetsbrevet. Ingen session →
 * superuser, så tenant-scope är kritiskt (§ 23.2-mönstret): tenanten
 * resolvas på sin globalt unika slug och stämplas på raden — aldrig något ur
 * request-bodyn. Namn och e-post är frivilliga (återkoppling); e-posten
 * fältmaskas för AI och visas bara för personalen i inkorgen.
 */

export interface TipsPublicTenant {
  id: string;
  slug: string;
  name: string;
}

const SLUG_RE = /^[a-z0-9-]{2,64}$/;

export async function resolveTipsTenant(slug: string): Promise<TipsPublicTenant | null> {
  const s = (slug || '').trim().toLowerCase();
  if (!SLUG_RE.test(s)) return null;
  const su = await getSuperuserPb();
  if (!su.ok) {
    console.error('[content-items] public tenant fetch: superuser unavailable', su.reason);
    return null;
  }
  try {
    const t = await su.pb
      .collection('tenants')
      .getFirstListItem<{ id: string; slug: string; name?: string }>(su.pb.filter('slug = {:s}', { s }), { fields: 'id,slug,name' });
    return { id: t.id, slug: t.slug, name: t.name || 'Movexum' };
  } catch {
    return null;
  }
}

export type PublicTipResult = { ok: true } | { ok: false; error: string; status: number };

export async function submitPublicContentTip(tenant: TipsPublicTenant, body: Record<string, unknown>): Promise<PublicTipResult> {
  if (body.consent !== true) return { ok: false, status: 400, error: 'Du behöver godkänna hur uppgifterna hanteras innan du skickar in.' };
  const v = validateContentTipInput(body, { allowSubmitter: true });
  if (!v.ok) return { ok: false, status: 400, error: v.error };
  const su = await getSuperuserPb();
  if (!su.ok) return { ok: false, status: 503, error: 'Tipset kan inte tas emot just nu. Försök igen senare.' };
  let id: string;
  try {
    const created = await su.pb.collection(CONTENT_ITEMS).create<{ id: string }>({
      tenant: tenant.id,
      kind: 'tips',
      source: 'public',
      status: 'new',
      title: v.value.title,
      text: v.value.text,
      url: v.value.url,
      source_ref: '',
      submitter_name: v.value.submitter_name,
      submitter_email: v.value.submitter_email
    });
    id = created.id;
  } catch (err) {
    const status = (err as { status?: number } | null)?.status;
    console.error('[content-items] public tip failed', { status });
    return { ok: false, status: 503, error: status === 404 ? CONTENT_MIGRATION_HINT : 'Tipset kunde inte sparas. Försök igen.' };
  }
  await notifyEditors(su.pb, tenant.id, id, v.value.title, undefined, 'Från tipssidan');
  return { ok: true };
}
