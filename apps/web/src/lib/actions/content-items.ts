'use server';

import { revalidatePath } from 'next/cache';
import { getServerPb, requireUser, type SessionUser } from '@/lib/auth.server';
import { canAccessModuleForUser, hasRole } from '@/lib/rbac';
import {
  deleteContentItem,
  pickContentSuggestion,
  setContentItemStatus,
  submitContentTip,
  INBOX_PATH,
  type Actor
} from '@/lib/core/write';
import type { Role } from '@platform/shared';

/**
 * Nyhetsbrevsinkorgen (CLAUDE.md § 74) — tunna server actions. RBAC-grind
 * här (vem som får tipsa, vem som hanterar inkorgen), validering/tenant/
 * audit/notiser i `lib/core/write/content-items.ts`.
 */

const EDITOR_ROLES: Role[] = ['admin', 'incubator_lead', 'coach', 'mentor'];

export interface ContentActionState {
  ok?: boolean;
  error?: string;
  notice?: string;
  id?: string;
}

function actorOf(user: SessionUser): Actor {
  return { kind: 'user', id: user.id, tenant: user.tenant, roles: user.roles };
}

function revalidate() {
  revalidatePath(INBOX_PATH);
  revalidatePath('/kommunikation');
}

export interface TipFormInput {
  title?: string;
  text?: string;
  url?: string;
}

/**
 * "Tipsa nyhetsbrevet" — från anslagstavlan, Kommunikation eller Mitt bolag.
 * Personal tipsar som kollega; en bolagsmedlem tipsar från sitt bolag (det
 * första länkade — verifierat här, bolaget läses tenant-verifierat i lagret).
 */
export async function submitContentTipAction(input: TipFormInput): Promise<ContentActionState> {
  const user = await requireUser();
  const isStaff = hasRole(user.roles, EDITOR_ROLES);
  const isMember = hasRole(user.roles, ['startup_member']) && user.linkedStartups.length > 0;
  if (!isStaff && !isMember) return { error: 'Din roll kan inte tipsa nyhetsbrevet.' };
  const pb = await getServerPb();
  const res = await submitContentTip(pb, actorOf(user), {
    input: { title: input.title, text: input.text, url: input.url },
    kind: 'tips',
    source: isStaff ? 'staff' : 'startup',
    startupId: isStaff ? null : user.linkedStartups[0]
  });
  if (!res.ok) return { error: res.error };
  revalidate();
  return { ok: true, id: res.value.id, notice: 'Tack! Tipset ligger nu i nyhetsbrevsinkorgen.' };
}

async function editor(): Promise<{ user: SessionUser; pb: Awaited<ReturnType<typeof getServerPb>> } | { error: string }> {
  const user = await requireUser();
  if (!hasRole(user.roles, EDITOR_ROLES) || !canAccessModuleForUser(user.roles, 'kommunikation', user.enabledModules)) {
    return { error: 'Bara Movexum-personal med Kommunikation i menyn hanterar inkorgen.' };
  }
  return { user, pb: await getServerPb() };
}

/** Kommunikatörens egen notis — hamnar direkt bland de valda. */
export async function addManualContentItemAction(input: TipFormInput): Promise<ContentActionState> {
  const e = await editor();
  if ('error' in e) return { error: e.error };
  const res = await submitContentTip(e.pb, actorOf(e.user), { input: { title: input.title, text: input.text, url: input.url }, kind: 'manual', source: 'staff', status: 'picked' });
  if (!res.ok) return { error: res.error };
  revalidate();
  return { ok: true, id: res.value.id };
}

export async function setContentItemStatusAction(id: string, status: string): Promise<ContentActionState> {
  const e = await editor();
  if ('error' in e) return { error: e.error };
  const res = await setContentItemStatus(e.pb, actorOf(e.user), id, status);
  if (!res.ok) return { error: res.error };
  revalidate();
  return { ok: true, id: res.value.id };
}

export async function pickContentSuggestionAction(key: string): Promise<ContentActionState> {
  const e = await editor();
  if ('error' in e) return { error: e.error };
  const res = await pickContentSuggestion(e.pb, actorOf(e.user), key);
  if (!res.ok) return { error: res.error };
  revalidate();
  return { ok: true, id: res.value.id };
}

export async function deleteContentItemAction(id: string): Promise<ContentActionState> {
  const e = await editor();
  if ('error' in e) return { error: e.error };
  const res = await deleteContentItem(e.pb, actorOf(e.user), id);
  if (!res.ok) return { error: res.error };
  revalidate();
  return { ok: true };
}
