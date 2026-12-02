'use client';

import { useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { installCommAgentsAction } from '@/lib/actions/communication';
import { actionErrorMessage } from '@/lib/action-error';
import { LINK, QUIET } from './ui';

/** Kopierar en färgkod (hex) till urklipp. */
export function CopyHex({ value }: { value: string }) {
  const [copied, setCopied] = useState(false);
  async function copy() {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    } catch {
      /* urklipp blockerat — koden syns ändå på kortet */
    }
  }
  return (
    <button
      type="button"
      onClick={copy}
      className={`mx-tnum shrink-0 text-[12.5px] ${QUIET}`}
      title="Kopiera färgkoden"
    >
      {copied ? 'Kopierad' : value}
    </button>
  );
}

/** Installerar de av portalens AI-agenter som saknas (admin/incubator_lead). */
export function InstallAgentsButton({ missing }: { missing: number }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  return (
    <div className="flex flex-wrap items-baseline gap-3 text-[13px]">
      <button
        type="button"
        className={LINK}
        disabled={pending}
        onClick={() =>
          start(async () => {
            try {
              const res = await installCommAgentsAction();
              setMsg(res.ok ? { ok: true, text: res.message || 'Klart.' } : { ok: false, text: res.error });
              router.refresh();
            } catch (err) {
              setMsg({ ok: false, text: actionErrorMessage(err, 'Kunde inte installera agenterna.') });
            }
          })
        }
      >
        {pending ? 'Installerar…' : `Installera ${missing} agent${missing === 1 ? '' : 'er'}`}
      </button>
      {msg ? (
        <span className="text-foreground-muted">{msg.text}</span>
      ) : null}
    </div>
  );
}
