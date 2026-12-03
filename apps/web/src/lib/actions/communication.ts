'use server';

import { revalidatePath } from 'next/cache';
import { getServerPb, requireUser } from '@/lib/auth.server';
import { canAccessModuleForUser, hasRole } from '@/lib/rbac';
import {
  COMM_AGENT_ADMIN_ROLES,
  COMM_MANAGE_ROLES,
  COMM_RESOURCE_SECTION_META,
  COMM_LOGO_MIMES,
  COMM_PHOTO_MIMES,
  isRecordId,
  validateCommResourceInput,
  type Role
} from '@platform/shared';
import { writeWithFallback } from '@/lib/core/write/helpers';
import { logAgentAction } from '@/lib/core/write/audit';
import type { Actor } from '@/lib/core/write/types';
import { describePbError } from '@/lib/pb-error';
import { COMM_RESOURCES_COLLECTION, ensureCommAgents, getCommResource } from '@/lib/communication/data';

// Kommunikationsportalen (CLAUDE.md § 62) — server actions. Rollen prövas
// HÄR (createRule är roll-lös per § 21.3); tenant sätts alltid från den
// inloggade. Superuser bara vid PB v0.23.4:s tysta regel-nekande, efter
// verifierad roll + tenant. Audit i agent_actions är PII-fri (rubrik,
// sektion, märkning — aldrig filinnehåll).

export type CommActionResult = { ok: true; message?: string } | { ok: false; error: string };

function actorOf(user: { id: string; tenant: string; roles: Role[] }): Actor {
  return { kind: 'user', id: user.id, tenant: user.tenant, roles: user.roles };
}

async function requireManager() {
  const user = await requireUser();
  if (!canAccessModuleForUser(user.roles, 'kommunikation', user.enabledModules)) {
    return { error: 'Du har inte tillgång till Kommunikationsportalen.' as const };
  }
  if (!hasRole(user.roles, [...COMM_MANAGE_ROLES])) {
    return { error: 'Bara administratörer, inkubatorledning och coacher kan ändra materialet.' as const };
  }
  return { user };
}

/** Installerar de av portalens AI-agenter som saknas (admin/incubator_lead). */
export async function installCommAgentsAction(): Promise<CommActionResult> {
  const user = await requireUser();
  if (!hasRole(user.roles, [...COMM_AGENT_ADMIN_ROLES])) {
    return { ok: false, error: 'Bara administratörer och inkubatorledningen kan installera agenter.' };
  }
  const pb = await getServerPb();
  const res = await ensureCommAgents(pb, actorOf(user));
  revalidatePath('/kommunikation');
  revalidatePath('/toolbox');
  if (res.failed.length > 0) {
    return {
      ok: false,
      error: `${res.failed.length} agent(er) kunde inte installeras. Försök igen, eller kontrollera att POCKETBASE_SUPERUSER_* är satt på web-appen.`
    };
  }
  return {
    ok: true,
    message: res.created.length ? `${res.created.length} agent(er) installerade.` : 'Alla agenter finns redan.'
  };
}

/** Skapar eller uppdaterar ett material utan fil (länk) — eller bara metadata på ett befintligt. */
export async function saveCommResourceAction(formData: FormData): Promise<CommActionResult> {
  const gate = await requireManager();
  if ('error' in gate) return { ok: false, error: gate.error as string };
  const { user } = gate;

  const v = validateCommResourceInput({
    title: formData.get('title'),
    description: formData.get('description'),
    section: formData.get('section'),
    badge: formData.get('badge'),
    link_url: formData.get('link_url'),
    sort_order: formData.get('sort_order'),
    backdrop: formData.get('backdrop'),
    album: formData.get('album')
  });
  if (!v.ok) return { ok: false, error: v.error };

  const pb = await getServerPb();
  const actor = actorOf(user);
  const idRaw = String(formData.get('id') || '');
  if (v.value.section === 'bildbank' && !idRaw) {
    return { ok: false, error: 'Bildbanken tar bara uppladdade foton (JPEG eller PNG) — välj en bild.' };
  }
  if (v.value.section === 'logotyper' && !idRaw) {
    return { ok: false, error: 'Välj en logotypfil att ladda upp.' };
  }
  const audit = {
    title: v.value.title,
    section: v.value.section,
    section_label: COMM_RESOURCE_SECTION_META[v.value.section].label,
    badge: v.value.badge || null,
    has_link: Boolean(v.value.link_url)
  };

  try {
    if (idRaw) {
      if (!isRecordId(idRaw)) return { ok: false, error: 'Ogiltigt material.' };
      const existing = await getCommResource(pb, user.tenant, idRaw);
      if (!existing) return { ok: false, error: 'Materialet hittades inte.' };
      if (!v.value.link_url && !existing.file) {
        return { ok: false, error: 'Ange en länk eller ladda upp en fil.' };
      }
      // Bildbanken innehåller foton som dokumenten bäddar in — aldrig länkar.
      if (v.value.section === 'bildbank' && (!existing.file || !(COMM_PHOTO_MIMES as readonly string[]).includes(existing.mime))) {
        return { ok: false, error: 'Bildbanken tar bara uppladdade foton (JPEG eller PNG).' };
      }
      // Logotyper är alltid uppladdade filer i ett logotypformat — aldrig länkar.
      if (v.value.section === 'logotyper' && (!existing.file || !(COMM_LOGO_MIMES as readonly string[]).includes(existing.mime))) {
        return { ok: false, error: 'Logotyper laddas upp som SVG, PNG, JPG, WEBP, EPS/AI, PDF eller ZIP.' };
      }
      await writeWithFallback(pb, (c) =>
        c.collection(COMM_RESOURCES_COLLECTION).update(idRaw, { ...v.value, updated_by: user.id })
      );
      await logAgentAction(pb, { actor, action_type: 'update', collection: COMM_RESOURCES_COLLECTION, record_id: idRaw, after_value: audit });
    } else {
      if (!v.value.link_url) return { ok: false, error: 'Ange en länk eller ladda upp en fil.' };
      const rec = await writeWithFallback(pb, (c) =>
        c.collection(COMM_RESOURCES_COLLECTION).create({
          ...v.value,
          tenant: user.tenant,
          created_by: user.id,
          updated_by: user.id
        })
      );
      await logAgentAction(pb, { actor, action_type: 'create', collection: COMM_RESOURCES_COLLECTION, record_id: String(rec.id), after_value: audit });
    }
  } catch (err) {
    console.error('[kommunikation] save resource failed', { tenant: user.tenant, status: (err as { status?: number })?.status });
    return { ok: false, error: describePbError(err, 'Kunde inte spara materialet.') };
  }
  revalidatePath('/kommunikation');
  return { ok: true };
}

export async function deleteCommResourceAction(id: string): Promise<CommActionResult> {
  const gate = await requireManager();
  if ('error' in gate) return { ok: false, error: gate.error as string };
  const { user } = gate;
  if (!isRecordId(id)) return { ok: false, error: 'Ogiltigt material.' };
  const pb = await getServerPb();
  const existing = await getCommResource(pb, user.tenant, id);
  if (!existing) return { ok: false, error: 'Materialet hittades inte.' };
  try {
    await writeWithFallback(pb, (c) => c.collection(COMM_RESOURCES_COLLECTION).delete(id), { fallbackOn404: true });
  } catch (err) {
    return { ok: false, error: describePbError(err, 'Kunde inte ta bort materialet.') };
  }
  await logAgentAction(pb, {
    actor: actorOf(user),
    action_type: 'update',
    collection: COMM_RESOURCES_COLLECTION,
    record_id: id,
    after_value: { title: existing.title, section: existing.section, deleted: true }
  });
  revalidatePath('/kommunikation');
  return { ok: true };
}
