'use client';

import { useState } from 'react';
import { formatDateKey } from '@platform/shared';
import { Icon } from '@/components/proto/Icon';
import {
  BTN_DANGER,
  BTN_GHOST,
  BTN_PRIMARY,
  BTN_SECONDARY,
  CARD,
  CardTitle,
  EmptyState,
  INPUT,
  IconTile,
  LABEL,
  Notice,
  StatusChip
} from '@/components/hr/ui';
import { useHrAction } from '@/components/hr/useHrAction';
import { hrApi } from '@/lib/hr/client';
import type { PoliciesView, PolicyView } from '@/lib/hr/flow-views.server';

interface Draft {
  id: string;
  title: string;
  summary: string;
  body: string;
  linkUrl: string;
  requiresAck: boolean;
  active: boolean;
  newVersion: boolean;
}

const EMPTY: Draft = { id: '', title: '', summary: '', body: '', linkUrl: '', requiresAck: true, active: true, newVersion: false };

export function PoliciesWorkspace({ view }: { view: PoliciesView }) {
  const isHr = view.access.isHr;
  const action = useHrAction();
  const [open, setOpen] = useState<string | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);

  async function ack(id: string) {
    await action.run(() => hrApi('policy-ack', { id }));
  }

  async function save(e: React.FormEvent) {
    e.preventDefault();
    if (!draft || action.busy) return;
    const ok = await action.run(() => hrApi('policy-save', { ...draft }), 'Policyn är sparad.');
    if (ok) setDraft(null);
  }

  async function remove(p: PolicyView) {
    if (!window.confirm(`Ta bort policyn "${p.title}"? Bekräftelserna tas också bort.`)) return;
    await action.run(() => hrApi('policy-delete', { id: p.id }));
  }

  function edit(p: PolicyView) {
    setDraft({
      id: p.id,
      title: p.title,
      summary: p.summary,
      body: p.body,
      linkUrl: p.linkUrl,
      requiresAck: p.requiresAck,
      active: p.active,
      newVersion: false
    });
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <IconTile icon="book" tone="purple" size="lg" />
          <div>
            <h2 className="text-lg font-semibold text-foreground">Policyer och handbok</h2>
            <p className="text-[13px] text-foreground-muted">
              {view.toAck > 0
                ? `${view.toAck} ${view.toAck === 1 ? 'policy väntar' : 'policyer väntar'} på att du bekräftar.`
                : 'Här står det som gäller hos oss.'}
            </p>
          </div>
        </div>
        {isHr && !draft && (
          <button type="button" className={BTN_PRIMARY} onClick={() => setDraft({ ...EMPTY })}>
            <Icon name="plus" size={16} />
            Ny policy
          </button>
        )}
      </div>

      {action.error && <Notice tone="orange">{action.error}</Notice>}
      {action.done && (
        <Notice tone="green" icon="check">
          {action.done}
        </Notice>
      )}

      {draft && (
        <form onSubmit={save} className={`${CARD} space-y-4 p-5`}>
          <CardTitle
            icon="pencil"
            tone="purple"
            title={draft.id ? 'Ändra policy' : 'Ny policy'}
            hint="Texten kan skrivas med rubriker (##), punktlistor (-) och **fetstil**."
          />
          <div className="grid gap-4 lg:grid-cols-2">
            <div>
              <label className={LABEL} htmlFor="pol-title">
                Rubrik
              </label>
              <input
                id="pol-title"
                className={INPUT}
                value={draft.title}
                onChange={(e) => setDraft({ ...draft, title: e.target.value })}
                maxLength={160}
                required
              />
            </div>
            <div>
              <label className={LABEL} htmlFor="pol-link">
                Länk till dokument (valfritt)
              </label>
              <input
                id="pol-link"
                className={INPUT}
                value={draft.linkUrl}
                onChange={(e) => setDraft({ ...draft, linkUrl: e.target.value })}
                placeholder="https://"
              />
            </div>
          </div>
          <div>
            <label className={LABEL} htmlFor="pol-summary">
              Kort sammanfattning
            </label>
            <input
              id="pol-summary"
              className={INPUT}
              value={draft.summary}
              onChange={(e) => setDraft({ ...draft, summary: e.target.value })}
              maxLength={300}
            />
          </div>
          <div>
            <label className={LABEL} htmlFor="pol-body">
              Text
            </label>
            <textarea
              id="pol-body"
              className={`${INPUT} min-h-56 font-body`}
              value={draft.body}
              onChange={(e) => setDraft({ ...draft, body: e.target.value })}
            />
          </div>
          <div className="flex flex-wrap gap-x-6 gap-y-2 text-[13px] text-foreground">
            <label className="inline-flex items-center gap-2">
              <input type="checkbox" checked={draft.requiresAck} onChange={(e) => setDraft({ ...draft, requiresAck: e.target.checked })} />
              Alla ska bekräfta att de läst
            </label>
            <label className="inline-flex items-center gap-2">
              <input type="checkbox" checked={draft.active} onChange={(e) => setDraft({ ...draft, active: e.target.checked })} />
              Publicerad
            </label>
            {draft.id && (
              <label className="inline-flex items-center gap-2">
                <input type="checkbox" checked={draft.newVersion} onChange={(e) => setDraft({ ...draft, newVersion: e.target.checked })} />
                Ny version — alla bekräftar på nytt
              </label>
            )}
          </div>
          <div className="flex flex-wrap gap-2">
            <button type="submit" className={BTN_PRIMARY} disabled={action.busy}>
              {action.busy ? 'Sparar…' : 'Spara policy'}
            </button>
            <button type="button" className={BTN_SECONDARY} onClick={() => setDraft(null)}>
              Avbryt
            </button>
          </div>
        </form>
      )}

      {view.policies.length === 0 ? (
        <EmptyState
          icon="book"
          title="Inga policyer än"
          text={isHr ? 'Lägg upp den första policyn med knappen Ny policy.' : 'HR har inte lagt upp några policyer ännu.'}
        />
      ) : (
        <ul className="grid gap-4 lg:grid-cols-2">
          {view.policies.map((p) => {
            const expanded = open === p.id;
            const needsAck = p.active && (p.state === 'missing' || p.state === 'outdated');
            return (
              <li key={p.id} className={`${CARD} flex flex-col p-5 ${expanded ? 'lg:col-span-2' : ''}`}>
                <div className="flex items-start gap-3">
                  <IconTile icon="book" tone={needsAck ? 'yellow' : 'purple'} />
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                      <h3 className="text-[15px] font-semibold text-foreground">{p.title}</h3>
                      <StatusChip>Version {p.version}</StatusChip>
                      {!p.active && <StatusChip tone="neutral">Ej publicerad</StatusChip>}
                      {p.state === 'acked' && (
                        <StatusChip tone="green">
                          <Icon name="check" size={11} />
                          Bekräftad
                        </StatusChip>
                      )}
                      {p.state === 'missing' && p.active && <StatusChip tone="yellow">Att bekräfta</StatusChip>}
                      {p.state === 'outdated' && p.active && <StatusChip tone="yellow">Ny version att bekräfta</StatusChip>}
                    </div>
                    {p.summary && <p className="mt-1 text-[13px] leading-snug text-foreground-muted">{p.summary}</p>}
                    <p className="mt-1 text-[12px] text-foreground-subtle">
                      Uppdaterad {formatDateKey(p.updated.slice(0, 10))}
                      {p.ackedAt ? ` · du bekräftade ${formatDateKey(p.ackedAt.slice(0, 10))}` : ''}
                    </p>
                  </div>
                </div>

                {expanded && (
                  <div className="mt-4 border-t border-default pt-4">
                    {p.bodyHtml ? (
                      <div
                        className="mx-prose max-w-3xl text-sm leading-relaxed text-foreground [&_h2]:mt-4 [&_h2]:text-base [&_h2]:font-semibold [&_h3]:mt-3 [&_h3]:font-semibold [&_li]:ml-5 [&_li]:list-disc [&_p]:mt-2"
                        // Texten är escapad och byggd av lib/safe-html på servern (§ 10.3).
                        dangerouslySetInnerHTML={{ __html: p.bodyHtml }}
                      />
                    ) : (
                      <p className="text-[13px] text-foreground-muted">Policyn har ingen text här — se länken.</p>
                    )}
                  </div>
                )}

                {isHr && p.ackedCount !== null && (
                  <details className="mt-4 rounded-xl bg-canvas-subtle px-3.5 py-2.5 text-[13px]">
                    <summary className="cursor-pointer font-semibold text-foreground">
                      {p.ackedCount} av {view.employees} har bekräftat
                    </summary>
                    <p className="mt-2 text-foreground-muted">
                      {p.missingNames.length === 0 ? 'Alla i registret har bekräftat.' : `Saknas: ${p.missingNames.join(', ')}`}
                    </p>
                  </details>
                )}

                <div className="mt-4 flex flex-wrap items-center gap-2">
                  {needsAck && (
                    <button type="button" className={BTN_PRIMARY} disabled={action.busy} onClick={() => void ack(p.id)}>
                      <Icon name="check" size={16} />
                      Jag har läst och förstått
                    </button>
                  )}
                  <button type="button" className={BTN_SECONDARY} onClick={() => setOpen(expanded ? null : p.id)}>
                    {expanded ? 'Stäng' : 'Läs policyn'}
                  </button>
                  {p.linkUrl && (
                    <a className={BTN_GHOST} href={p.linkUrl} target="_blank" rel="noopener noreferrer">
                      <Icon name="external" size={13} />
                      Öppna dokumentet
                    </a>
                  )}
                  {isHr && (
                    <span className="ml-auto flex gap-1">
                      <button type="button" className={BTN_GHOST} onClick={() => edit(p)}>
                        <Icon name="pencil" size={13} />
                        Ändra
                      </button>
                      <button type="button" className={BTN_DANGER} onClick={() => void remove(p)}>
                        Ta bort
                      </button>
                    </span>
                  )}
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
