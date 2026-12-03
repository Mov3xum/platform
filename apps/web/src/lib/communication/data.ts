import 'server-only';
import type PocketBase from 'pocketbase';
import {
  COMM_RESOURCE_SECTIONS,
  normalizeCommLogoBackdrop,
  sortCommResources,
  type CommLogoBackdrop,
  type CommResourceBadge,
  type CommResourceSection
} from '@platform/shared';
import { describePbError } from '@/lib/pb-error';
import { writeWithFallback } from '@/lib/core/write/helpers';
import { logAgentAction } from '@/lib/core/write/audit';
import type { Actor } from '@/lib/core/write/types';
import { snapshotToolVersion } from '@/lib/tools/versioning';
import { COMM_AGENTS, COMM_AGENT_KEYS, commAgentToolRecord } from './agents';

// Kommunikationsportalens läs- och installationsväg (CLAUDE.md § 62).
// Läsningar går med användarens token (RLS § 21: staff/observer i tenanten).
// Fail-soft: ett läsfel ger en synlig notis på sidan, aldrig en tom portal
// som ser ut som "inget material".

export const COMM_RESOURCES_COLLECTION = 'comm_resources';

export interface CommResourceRow {
  id: string;
  section: CommResourceSection;
  title: string;
  description: string;
  badge: CommResourceBadge | '';
  link_url: string;
  file: string;
  filename: string;
  mime: string;
  size_bytes: number;
  sort_order: number;
  /** Ytan en logotyp förhandsvisas på (bara sektionen `logotyper`). */
  backdrop: CommLogoBackdrop;
  /** Album i bildbanken (tomt = utan album). */
  album: string;
  /** Logotypens PNG-version för dokumenten (§ 66); tomt = saknas. */
  raster: string;
  updated: string;
}

export interface CommResourceList {
  bySection: Record<CommResourceSection, CommResourceRow[]>;
  total: number;
  error: string | null;
  /** Kollektionen finns inte på instansen (migration 1700000226 ej körd). */
  missingCollection: boolean;
}

function emptyBySection(): Record<CommResourceSection, CommResourceRow[]> {
  return Object.fromEntries(COMM_RESOURCE_SECTIONS.map((s) => [s, []])) as unknown as Record<
    CommResourceSection,
    CommResourceRow[]
  >;
}

function toRow(r: Record<string, unknown>): CommResourceRow | null {
  const section = String(r.section ?? '') as CommResourceSection;
  if (!(COMM_RESOURCE_SECTIONS as readonly string[]).includes(section)) return null;
  return {
    id: String(r.id),
    section,
    title: String(r.title ?? ''),
    description: String(r.description ?? ''),
    badge: (r.badge === 'extern' || r.badge === 'intern' ? r.badge : '') as CommResourceBadge | '',
    link_url: String(r.link_url ?? ''),
    file: String(r.file ?? ''),
    filename: String(r.filename ?? ''),
    mime: String(r.mime ?? ''),
    size_bytes: Number(r.size_bytes) || 0,
    sort_order: Number.isFinite(Number(r.sort_order)) ? Number(r.sort_order) : 100,
    backdrop: normalizeCommLogoBackdrop(r.backdrop),
    album: String(r.album ?? '').trim(),
    raster: String(r.raster ?? ''),
    updated: String(r.updated ?? '')
  };
}

export async function listCommResources(pb: PocketBase, tenant: string): Promise<CommResourceList> {
  const bySection = emptyBySection();
  try {
    const res = await pb.collection(COMM_RESOURCES_COLLECTION).getList(1, 500, {
      filter: pb.filter('tenant = {:tenant}', { tenant }),
      fields: 'id,section,title,description,badge,link_url,file,filename,mime,size_bytes,sort_order,backdrop,album,raster,updated'
    });
    for (const raw of res.items) {
      const row = toRow(raw as unknown as Record<string, unknown>);
      if (row) bySection[row.section].push(row);
    }
    for (const s of COMM_RESOURCE_SECTIONS) bySection[s] = sortCommResources(bySection[s]);
    const truncated = res.totalItems > res.items.length;
    return {
      bySection,
      total: res.totalItems,
      error: truncated ? `Visar ${res.items.length} av ${res.totalItems} material.` : null,
      missingCollection: false
    };
  } catch (err) {
    const status = (err as { status?: number })?.status;
    if (status === 404) {
      return { bySection, total: 0, error: null, missingCollection: true };
    }
    console.error('[kommunikation] list resources failed', { tenant, status });
    return { bySection, total: 0, error: describePbError(err, 'Kunde inte läsa materialet.'), missingCollection: false };
  }
}

export async function getCommResource(pb: PocketBase, tenant: string, id: string): Promise<CommResourceRow | null> {
  try {
    const raw = (await pb.collection(COMM_RESOURCES_COLLECTION).getOne(id)) as unknown as Record<string, unknown>;
    if (String(raw.tenant ?? '') !== tenant) return null;
    return toRow(raw);
  } catch {
    return null;
  }
}

// ─── AI-agenterna ────────────────────────────────────────────────────────────

export interface InstalledCommAgent {
  id: string;
  active: boolean;
}

/** Portalens agenter som finns i tenanten, nycklade på `tools.key`. */
export async function loadCommAgents(pb: PocketBase, tenant: string): Promise<Map<string, InstalledCommAgent>> {
  const out = new Map<string, InstalledCommAgent>();
  try {
    const keyFilter = COMM_AGENT_KEYS.map((_, i) => `key = {:k${i}}`).join(' || ');
    const params: Record<string, string> = { tenant };
    COMM_AGENT_KEYS.forEach((k, i) => (params[`k${i}`] = k));
    const res = await pb.collection('tools').getList(1, 50, {
      filter: pb.filter(`tenant = {:tenant} && (${keyFilter})`, params),
      fields: 'id,key,active'
    });
    for (const r of res.items) {
      out.set(String(r.key), { id: String(r.id), active: r.active !== false });
    }
  } catch (err) {
    console.error('[kommunikation] load agents failed', { tenant, status: (err as { status?: number })?.status });
  }
  return out;
}

export interface EnsureCommAgentsResult {
  created: string[];
  failed: string[];
}

/**
 * Skapar de av portalens agenter som saknas i tenanten. Idempotent: unikt
 * index (tenant, key) i `tools`, och en befintlig rad skrivs ALDRIG över —
 * kommunikatörens justeringar i Verktygslådan gäller. Anroparen har
 * verifierat rollen (admin/incubator_lead, samma krets som skapar agenter i
 * Verktygslådan); superuser används bara vid PB v0.23.4:s tysta regel-
 * nekande. Varje skapad agent versioneras (§ 16.6) och auditeras.
 */
export async function ensureCommAgents(pb: PocketBase, actor: Actor): Promise<EnsureCommAgentsResult> {
  const existing = await loadCommAgents(pb, actor.tenant);
  const created: string[] = [];
  const failed: string[] = [];
  for (const def of COMM_AGENTS) {
    if (existing.has(def.key)) continue;
    try {
      const record = await writeWithFallback(pb, (client) =>
        client.collection('tools').create({
          ...commAgentToolRecord(def),
          tenant: actor.tenant,
          created_by: actor.id
        })
      );
      created.push(def.key);
      await snapshotToolVersion(pb, String(record.id), actor.tenant, actor.id);
      await logAgentAction(pb, {
        actor,
        action_type: 'create',
        collection: 'tools',
        record_id: String(record.id),
        after_value: { key: def.key, name: def.name, source: 'kommunikationsportalen' }
      });
    } catch (err) {
      // En parallell installation kan ha hunnit före (unikt index) — läs om.
      const again = await loadCommAgents(pb, actor.tenant);
      if (again.has(def.key)) continue;
      failed.push(def.key);
      console.error('[kommunikation] install agent failed', {
        tenant: actor.tenant,
        key: def.key,
        status: (err as { status?: number })?.status
      });
    }
  }
  return { created, failed };
}
