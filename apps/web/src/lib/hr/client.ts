/**
 * Klientens anrop till personalmodulens routes (CLAUDE.md § 72). Kastar
 * aldrig: ett fel kommer tillbaka som `{ ok: false, error }`.
 */
export type HrApiResult = { ok: true; [key: string]: unknown } | { ok: false; error: string };

async function parse(res: Response): Promise<HrApiResult> {
  let data: unknown = null;
  try {
    data = await res.json();
  } catch {
    data = null;
  }
  if (data && typeof data === 'object' && (data as { ok?: unknown }).ok === true) return data as HrApiResult;
  const error =
    data && typeof data === 'object' && typeof (data as { error?: unknown }).error === 'string'
      ? (data as { error: string }).error
      : res.status === 413
        ? 'Filen är för stor.'
        : `Det gick inte (HTTP ${res.status}). Försök igen.`;
  return { ok: false, error };
}

export async function hrApi(op: string, body: Record<string, unknown> = {}): Promise<HrApiResult> {
  try {
    const res = await fetch(`/api/personal/${op}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body)
    });
    return await parse(res);
  } catch {
    return { ok: false, error: 'Ingen kontakt med servern. Kontrollera uppkopplingen och försök igen.' };
  }
}

export async function hrUpload(op: string, fields: Record<string, string>, file: File | null): Promise<HrApiResult> {
  const form = new FormData();
  form.set('op', op);
  for (const [key, value] of Object.entries(fields)) form.set(key, value);
  if (file) form.set('file', file);
  try {
    const res = await fetch('/api/personal/upload', { method: 'POST', body: form });
    return await parse(res);
  } catch {
    return { ok: false, error: 'Ingen kontakt med servern. Kontrollera uppkopplingen och försök igen.' };
  }
}
