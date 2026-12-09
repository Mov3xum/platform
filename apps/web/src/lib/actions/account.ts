'use server';

import { cookies } from 'next/headers';
import { revalidatePath } from 'next/cache';
import { pbAuthGateHeaders } from '@/lib/pb-auth-gate';
import { checkRateLimit, clearFailures, recordFailure } from '@/lib/rate-limit';
import { redirect } from 'next/navigation';
import PocketBase from 'pocketbase';
import { AUTH_COOKIE, getServerPb, requireUser } from '@/lib/auth.server';
import { getServerPbUrl } from '@/lib/pb-url';
import { MAX_AVATAR_BYTES } from '@/lib/account-limits';

const PB_URL = getServerPbUrl();

type PbError = {
  status?: number;
  message?: string;
  data?: { data?: Record<string, { message?: string }>; message?: string };
};

export type UpdateProfileState = {
  error?: string;
  success?: boolean;
};

export type ChangePasswordState = {
  error?: string;
  success?: boolean;
};

export async function updateProfileAction(
  _prev: UpdateProfileState,
  formData: FormData
): Promise<UpdateProfileState> {
  const user = await requireUser();
  const pb = await getServerPb();

  const displayName = String(formData.get('display_name') || '').trim();
  const avatarFile = formData.get('avatar') as File | null;

  const updateData = new FormData();
  if (displayName) {
    updateData.append('display_name', displayName);
  }
  if (avatarFile && avatarFile.size > 0) {
    if (avatarFile.size > MAX_AVATAR_BYTES) {
      return { error: 'Profilbilden får inte vara större än 5 MB.' };
    }
    updateData.append('avatar', avatarFile);
  }

  try {
    // Auth-cookien bär bara tokenen (§ 68) — profilen läses färskt från
    // PocketBase vid varje request, så cookien behöver inte skrivas om.
    await pb.collection('users').update(user.id, updateData);
    // Namn och profilbild visas i skalet (root-layouten) — rendera om det.
    revalidatePath('/', 'layout');
  } catch (err: unknown) {
    const e = err as PbError;
    const fieldErrors = e.data?.data;
    if (fieldErrors) {
      const first = Object.values(fieldErrors)[0];
      if (first?.message) return { error: first.message };
    }
    return { error: e.data?.message || e.message || 'Uppdateringen misslyckades. Försök igen.' };
  }

  return { success: true };
}

const PASSWORD_CHANGE_MAX_FAILURES = 5;
const PASSWORD_CHANGE_WINDOW_MS = 15 * 60 * 1000;

export async function changePasswordAction(
  _prev: ChangePasswordState,
  formData: FormData
): Promise<ChangePasswordState> {
  const user = await requireUser();

  const currentPassword = String(formData.get('currentPassword') || '');
  const newPassword = String(formData.get('newPassword') || '');
  const newPasswordConfirm = String(formData.get('newPasswordConfirm') || '');

  if (!currentPassword || !newPassword || !newPasswordConfirm) {
    return { error: 'Alla fält är obligatoriska.' };
  }
  if (newPassword !== newPasswordConfirm) {
    return { error: 'De nya lösenorden matchar inte.' };
  }
  if (newPassword.length < 8) {
    return { error: 'Lösenordet måste vara minst 8 tecken.' };
  }

  // Nuvarande lösenord prövas mot PB — begränsa antalet felaktiga försök per
  // konto så att en kapad session inte kan gissa lösenordet (§ 21.8).
  const limitKey = `password-change:${user.id}`;
  const limit = await checkRateLimit(limitKey, PASSWORD_CHANGE_MAX_FAILURES);
  if (limit.blocked) {
    const retryMin = Math.max(1, Math.ceil(limit.retryAfterSec / 60));
    return { error: `För många felaktiga försök. Försök igen om ca ${retryMin} min.` };
  }

  // Verify current password by re-authenticating
  const freshPb = new PocketBase(PB_URL);
  try {
    await freshPb.collection('users').authWithPassword(user.email, currentPassword, { headers: pbAuthGateHeaders() });
  } catch {
    await recordFailure(limitKey, PASSWORD_CHANGE_WINDOW_MS);
    return { error: 'Nuvarande lösenord stämmer inte.' };
  }
  await clearFailures(limitKey);

  // Update password using the authenticated session
  try {
    await freshPb.collection('users').update(user.id, {
      password: newPassword,
      passwordConfirm: newPasswordConfirm,
      oldPassword: currentPassword
    });
  } catch (err: unknown) {
    const e = err as PbError;
    const fieldErrors = e.data?.data;
    if (fieldErrors) {
      const first = Object.values(fieldErrors)[0];
      if (first?.message) return { error: first.message };
    }
    return { error: e.data?.message || e.message || 'Lösenordsändringen misslyckades.' };
  }

  // Clear auth cookie – user must log in again with the new password
  const store = await cookies();
  store.delete(AUTH_COOKIE);
  redirect('/login?changed=1');
}
