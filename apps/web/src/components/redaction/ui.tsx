import type { ReactNode } from 'react';

export { Notice, btnGhost, btnPrimary, inputClass } from '@/app/upphandlingar/ui';

/** Smal panel i editorns sidokolumn. */
export function SidePanel({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="rounded-2xl border border-default bg-surface p-4">
      <h3 className="mb-2 text-sm font-semibold text-foreground">{title}</h3>
      {children}
    </section>
  );
}

export type ApiResult<T> = { ok: true; data: T } | { ok: false; error: string; status: number; problems?: string[] };

/** JSON-anrop mot maskningens route-handlers, med felet som text. */
export async function apiJson<T = Record<string, unknown>>(
  url: string,
  method: 'POST' | 'PUT' | 'DELETE',
  body?: unknown
): Promise<ApiResult<T>> {
  try {
    const res = await fetch(url, {
      method,
      headers: body === undefined ? undefined : { 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body)
    });
    const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    if (!res.ok) {
      return {
        ok: false,
        status: res.status,
        error: typeof data.error === 'string' ? data.error : `Anropet misslyckades (${res.status}).`,
        problems: Array.isArray(data.problems) ? data.problems.map(String) : undefined
      };
    }
    return { ok: true, data: data as T };
  } catch {
    return { ok: false, status: 0, error: 'Servern gick inte att nå. Kontrollera anslutningen och försök igen.' };
  }
}

export function formatBytes(bytes?: number | null): string {
  if (!bytes || bytes <= 0) return '–';
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}
