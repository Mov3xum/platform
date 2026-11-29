'use client';

import { useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { Icon } from '@/components/proto';
import { installCommAgentsAction } from '@/lib/actions/communication';
import { actionErrorMessage } from '@/lib/action-error';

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
      className="inline-flex items-center gap-1 font-mono text-[11.5px] text-foreground-muted hover:text-foreground"
      title="Kopiera färgkoden"
    >
      {copied ? 'Kopierad' : value}
      <Icon name={copied ? 'check' : 'copy'} size={11} />
    </button>
  );
}

/** Installerar de av portalens AI-agenter som saknas (admin/incubator_lead). */
export function InstallAgentsButton({ missing }: { missing: number }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  return (
    <div className="flex flex-wrap items-center gap-2">
      <button
        type="button"
        className="mx-btn mx-primary"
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
        <span className={`text-[12px] ${msg.ok ? 'text-movexum-morkgron' : 'text-movexum-morkorange'}`}>{msg.text}</span>
      ) : null}
    </div>
  );
}
