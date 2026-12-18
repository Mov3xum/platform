import 'server-only';
import type PocketBase from 'pocketbase';
import {
  buildContentSuggestions,
  isContentItemKind,
  isContentItemSource,
  isContentItemStatus,
  resolveUserModules,
  type ContentItem,
  type ContentItemStatus,
  type ContentSuggestion,
  type Role
} from '@platform/shared';
import { canAccessModuleForUser } from '@/lib/rbac';
import { getSuperuserPb } from '@/lib/integrations/credentials';
import { loadCompanyNews } from '@/lib/feed/activity-feed';

/**
 * Nyhetsbrevsinkorgen (`content_items`, CLAUDE.md § 74) — läsvägen. Läser med
 * användarens token (RLS § 21: staff/observer), fail-soft med synligt fel.
 */

export const CONTENT_ITEMS = 'content_items';
export const CONTENT_MIGRATION_HINT = 'Nyhetsbrevsinkorgen saknas i databasen — kör migration 1700000244 eller synken (setup-via-api.mjs).';

const FIELDS =
  'id,kind,source,status,title,text,url,source_ref,startup,submitted_by,submitter_name,submitter_email,campaign,picked_at,used_at,created,' +
  'expand.startup.id,expand.startup.name,expand.submitted_by.id,expand.submitted_by.display_name,expand.campaign.id,expand.campaign.title,expand.campaign.status';

interface Row {
  id: string;
  kind?: string;
  source?: string;
  status?: string;
  title?: string;
  text?: string;
  url?: string;
  source_ref?: string;
  startup?: string;
  submitted_by?: string;
  submitter_name?: string;
  submitter_email?: string;
  campaign?: string;
  picked_at?: string;
  used_at?: string;
  created?: string;
  expand?: {
    startup?: { id: string; name?: string };
    submitted_by?: { id: string; display_name?: string };
    campaign?: { id: string; title?: string; status?: string };
  };
}

export interface ContentItemView extends ContentItem {
  campaign_title?: string | null;
}

export function normalizeContentItem(r: Row): ContentItemView {
  return {
    id: r.id,
    kind: isContentItemKind(r.kind) ? r.kind : 'manual',
    source: isContentItemSource(r.source) ? r.source : 'staff',
    status: isContentItemStatus(r.status) ? r.status : 'new',
    title: r.title ?? '',
    text: r.text ?? '',
    url: r.url ?? '',
    source_ref: r.source_ref ?? '',
    startup: r.startup || null,
    startup_name: r.expand?.startup?.name ?? null,
    submitted_by: r.submitted_by || null,
    submitted_by_name: r.expand?.submitted_by?.display_name ?? null,
    submitter_name: r.submitter_name ?? '',
    submitter_email: r.submitter_email ?? '',
    campaign: r.campaign || null,
    campaign_title: r.expand?.campaign?.title ?? null,
    picked_at: r.picked_at || null,
    used_at: r.used_at || null,
    created: r.created ?? ''
  };
}

export interface ContentItemsResult {
  items: ContentItemView[];
  error?: string;
  missing?: boolean;
}

/** Posterna i tenanten, nyast först; valfritt bara vissa statusar. Tak 500. */
export async function listContentItems(pb: PocketBase, tenantId: string, opts: { statuses?: readonly ContentItemStatus[]; limit?: number } = {}): Promise<ContentItemsResult> {
  const statuses = (opts.statuses ?? []).filter(isContentItemStatus);
  const parts = ['tenant = {:t}'];
  const params: Record<string, unknown> = { t: tenantId };
  if (statuses.length) {
    parts.push(`(${statuses.map((s, i) => `status = {:s${i}}`).join(' || ')})`);
    statuses.forEach((s, i) => {
      params[`s${i}`] = s;
    });
  }
  try {
    const res = await pb.collection(CONTENT_ITEMS).getList<Row>(1, Math.min(opts.limit ?? 500, 500), {
      filter: pb.filter(parts.join(' && '), params),
      sort: '-created',
      expand: 'startup,submitted_by,campaign',
      fields: FIELDS
    });
    return { items: res.items.map(normalizeContentItem) };
  } catch (err) {
    const status = (err as { status?: number } | null)?.status;
    if (status === 404) return { items: [], missing: true, error: CONTENT_MIGRATION_HINT };
    return { items: [], error: 'Inkorgen kunde inte läsas just nu.' };
  }
}

export async function getContentItem(pb: PocketBase, tenantId: string, id: string): Promise<ContentItemView | null> {
  try {
    const row = await pb.collection(CONTENT_ITEMS).getOne<Row & { tenant?: string }>(id, { expand: 'startup,submitted_by,campaign', fields: `${FIELDS},tenant` });
    if (String(row.tenant) !== tenantId) return null;
    return normalizeContentItem(row);
  } catch {
    return null;
  }
}

interface EventRow {
  id: string;
  name?: string;
  starts_at?: string;
  location?: string;
  description?: string;
  status?: string;
}

/**
 * Förslagen: kommande event (30 d) och människopublicerat bolagsnytt
 * (`loadCompanyNews`, § 37.1) — visas, kopieras inte. Fail-soft per källa.
 */
export async function loadContentSuggestions(pb: PocketBase, tenantId: string, existing: readonly Pick<ContentItem, 'source_ref'>[], now = new Date()): Promise<{ suggestions: ContentSuggestion[]; notices: string[] }> {
  const notices: string[] = [];
  const horizon = new Date(now.getTime() + 31 * 86_400_000).toISOString().replace('T', ' ');
  const nowIso = now.toISOString().replace('T', ' ');
  let events: EventRow[] = [];
  try {
    const res = await pb.collection('incubator_events').getList<EventRow>(1, 50, {
      filter: pb.filter('tenant = {:t} && starts_at >= {:from} && starts_at <= {:to} && status != "cancelled"', { t: tenantId, from: nowIso, to: horizon }),
      sort: 'starts_at',
      fields: 'id,name,starts_at,location,description,status'
    });
    events = res.items;
  } catch {
    notices.push('Kommande event kunde inte läsas.');
  }
  const news = await loadCompanyNews(pb, tenantId, 12);
  const suggestions = buildContentSuggestions({
    now,
    events: events.map((e) => ({ id: e.id, name: e.name ?? '', starts_at: e.starts_at ?? '', location: e.location, description: e.description, status: e.status })),
    news: news.map((n) => ({ id: n.id.replace(/^act-/, ''), title: n.title, created: n.created, startup: n.startupId ?? null, startup_name: n.startupName ?? null })),
    existing
  });
  return { suggestions, notices };
}

/**
 * Vem som får notisen om ett nytt tips: Movexum-personal (admin,
 * inkubatorledning, coach) som har Kommunikation i sin meny — "den som har
 * inkorgen". Läses med superusern (users.enabled_modules), aldrig e-post.
 */
export async function listNewsletterEditors(pb: PocketBase, tenantId: string): Promise<string[]> {
  const su = await getSuperuserPb();
  const client = su.ok ? su.pb : pb;
  interface UserRow {
    id: string;
    roles?: unknown;
    enabled_modules?: unknown;
    disabled_modules?: unknown;
  }
  try {
    const res = await client.collection('users').getList<UserRow>(1, 200, {
      filter: client.filter('tenant = {:t}', { t: tenantId }),
      fields: 'id,roles,enabled_modules,disabled_modules'
    });
    const out: string[] = [];
    for (const u of res.items) {
      const roles = (Array.isArray(u.roles) ? u.roles : []).filter((r): r is Role => typeof r === 'string') as Role[];
      if (!roles.some((r) => r === 'admin' || r === 'incubator_lead' || r === 'coach')) continue;
      const enabled = resolveUserModules({ roles, stored: u.enabled_modules, legacyDisabled: u.disabled_modules });
      if (canAccessModuleForUser(roles, 'kommunikation', enabled)) out.push(u.id);
    }
    return out;
  } catch {
    return [];
  }
}
