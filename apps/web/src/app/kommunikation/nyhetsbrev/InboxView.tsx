'use client';

import Link from 'next/link';
import { useEffect, useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import QRCode from 'qrcode';
import {
  CONTENT_ITEM_KIND_LABELS,
  CONTENT_ITEM_SOURCE_LABELS,
  formatStockholmDateTime,
  type ContentInboxGroups,
  type ContentItem,
  type ContentSuggestion
} from '@platform/shared';
import { Icon } from '@/components/proto/Icon';
import { TipNewsletterButton } from '@/components/content/TipNewsletterButton';
import { actionErrorMessage } from '@/lib/action-error';
import {
  addManualContentItemAction,
  deleteContentItemAction,
  pickContentSuggestionAction,
  setContentItemStatusAction,
  type ContentActionState
} from '@/lib/actions/content-items';
import type { ContentItemView } from '@/lib/content-items/data';
import { LABEL, LINK, Notice, QUIET } from '../ui';

/**
 * Inkorgen (CLAUDE.md § 74), ren presentation + anrop av server actions.
 * Fyra delar: Till nästa nummer (valda), Nya tips, Förslag ur plattformen,
 * Skickat/avfärdat. Inget här skickar något — "Skapa nästa nummer" öppnar
 * chatten, utskicket skickas i Kampanjer.
 */

interface Props {
  groups: ContentInboxGroups;
  suggestions: ContentSuggestion[];
  canManage: boolean;
  agentMissing: boolean;
  chatHref: string | null;
  publicUrl: string | null;
  notices: string[];
}

function ItemMeta({ it }: { it: ContentItem }) {
  const who = it.submitted_by_name || it.submitter_name || null;
  return (
    <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-[12px] text-foreground-subtle">
      <span className={LABEL}>{CONTENT_ITEM_KIND_LABELS[it.kind]}</span>
      <span>{CONTENT_ITEM_SOURCE_LABELS[it.source]}</span>
      {who ? <span>{who}</span> : null}
      {it.submitter_email ? <span title="Visas bara här — når aldrig AI">{it.submitter_email}</span> : null}
      {it.startup_name ? <span>{it.startup_name}</span> : null}
      <span>{formatStockholmDateTime(it.created)}</span>
    </div>
  );
}

function ItemBody({ it }: { it: ContentItem }) {
  return (
    <>
      <div className="font-heading text-[15px] font-semibold text-foreground">{it.title}</div>
      {it.text ? <p className="mt-1 max-w-prose whitespace-pre-line text-[13px] leading-relaxed text-foreground-muted">{it.text}</p> : null}
      {it.url ? (
        <a href={it.url} target="_blank" rel="noopener noreferrer nofollow" className={`mt-1 inline-block break-all text-[12.5px] ${LINK}`}>
          {it.url}
        </a>
      ) : null}
      <ItemMeta it={it} />
    </>
  );
}

export function InboxView({ groups, suggestions, canManage, agentMissing, chatHref, publicUrl, notices }: Props) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [draft, setDraft] = useState({ title: '', text: '', url: '' });
  const [qr, setQr] = useState('');
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (!publicUrl) return;
    let cancelled = false;
    QRCode.toDataURL(publicUrl, { margin: 1, width: 320 })
      .then((d) => {
        if (!cancelled) setQr(d);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [publicUrl]);

  function run(fn: () => Promise<ContentActionState>) {
    start(async () => {
      setError(null);
      try {
        const res = await fn();
        if (!res.ok) setError(res.error ?? 'Något gick fel.');
        router.refresh();
      } catch (err) {
        setError(actionErrorMessage(err, 'Något gick fel. Ladda om sidan och försök igen.'));
      }
    });
  }

  const usedByIssue = new Map<string, { title: string; items: ContentItemView[] }>();
  for (const it of groups.used as ContentItemView[]) {
    const key = it.campaign ?? 'okant';
    const g = usedByIssue.get(key) ?? { title: it.campaign_title ?? 'Utan kopplat utskick', items: [] };
    g.items.push(it);
    usedByIssue.set(key, g);
  }

  return (
    <div className="space-y-12">
      {notices.map((n) => (
        <Notice key={n}>{n}</Notice>
      ))}
      {error ? <Notice>{error}</Notice> : null}

      {/* ── Till nästa nummer ─────────────────────────────────────────── */}
      <section id="valt" className="space-y-4">
        <div className="flex flex-wrap items-end justify-between gap-4 border-b border-default pb-3">
          <div>
            <h3 className={LABEL}>Till nästa nummer</h3>
            <p className="mt-1 text-[13px] text-foreground-muted">
              {groups.picked.length === 0 ? 'Inget valt än. Välj bland tipsen och förslagen nedan.' : `${groups.picked.length} ${groups.picked.length === 1 ? 'post' : 'poster'} valda, i den ordning de valdes.`}
            </p>
          </div>
          {canManage ? (
            <div className="flex flex-wrap items-center gap-3 text-[13px]">
              <button type="button" className={QUIET} onClick={() => setAdding((v) => !v)}>
                Lägg till egen notis
              </button>
              {chatHref ? (
                <Link href={chatHref} className="mx-btn mx-sm mx-primary">
                  <Icon name="sparkle" size={12} /> Skapa nästa nummer i chatten
                </Link>
              ) : (
                <span className="mx-btn mx-sm" aria-disabled="true" style={{ opacity: 0.5, pointerEvents: 'none' }}>
                  <Icon name="sparkle" size={12} /> Skapa nästa nummer i chatten
                </span>
              )}
            </div>
          ) : null}
        </div>
        {agentMissing ? (
          <Notice>
            Agenten för nyhetsbrevsunderlag är inte installerad eller avstängd. Öppna{' '}
            <Link href="/kommunikation#skriv" className={LINK}>
              Kommunikation
            </Link>{' '}
            så installeras den.
          </Notice>
        ) : null}
        {adding ? (
          <form
            className="grid max-w-xl gap-3 rounded-2xl border border-default bg-surface p-4"
            onSubmit={(e) => {
              e.preventDefault();
              run(async () => {
                const res = await addManualContentItemAction(draft);
                if (res.ok) {
                  setDraft({ title: '', text: '', url: '' });
                  setAdding(false);
                }
                return res;
              });
            }}
          >
            <label className="mx-field">
              <span className="mx-label">Rubrik</span>
              <input className="mx-input" value={draft.title} onChange={(e) => setDraft({ ...draft, title: e.target.value })} maxLength={160} />
            </label>
            <label className="mx-field">
              <span className="mx-label">Text</span>
              <textarea className="mx-textarea" rows={3} value={draft.text} onChange={(e) => setDraft({ ...draft, text: e.target.value })} maxLength={3000} />
            </label>
            <label className="mx-field">
              <span className="mx-label">Länk (valfritt)</span>
              <input className="mx-input" value={draft.url} onChange={(e) => setDraft({ ...draft, url: e.target.value })} inputMode="url" placeholder="https://…" />
            </label>
            <div className="flex gap-2">
              <button type="submit" className="mx-btn mx-sm mx-primary" disabled={pending || (!draft.title.trim() && !draft.text.trim())}>
                Lägg till bland valda
              </button>
              <button type="button" className="mx-btn mx-sm" onClick={() => setAdding(false)}>
                Avbryt
              </button>
            </div>
          </form>
        ) : null}
        {groups.picked.length > 0 ? (
          <ol className="divide-y divide-default">
            {groups.picked.map((it, i) => (
              <li key={it.id} id={`tips-${it.id}`} className="flex items-start gap-4 py-4">
                <span className="mt-1 w-6 shrink-0 text-right font-heading text-[15px] font-semibold text-foreground-subtle">{i + 1}</span>
                <div className="min-w-0 flex-1">
                  <ItemBody it={it} />
                </div>
                {canManage ? (
                  <div className="flex shrink-0 flex-col items-end gap-1 text-[12.5px]">
                    <button type="button" className={QUIET} disabled={pending} onClick={() => run(() => setContentItemStatusAction(it.id, 'new'))}>
                      Ta bort ur numret
                    </button>
                  </div>
                ) : null}
              </li>
            ))}
          </ol>
        ) : null}
      </section>

      {/* ── Nya tips ───────────────────────────────────────────────────── */}
      <section id="tips" className="space-y-4">
        <div className="flex flex-wrap items-end justify-between gap-4 border-b border-default pb-3">
          <div>
            <h3 className={LABEL}>Nya tips</h3>
            <p className="mt-1 text-[13px] text-foreground-muted">
              {groups.fresh.length === 0 ? 'Inga nya tips.' : `${groups.fresh.length} ${groups.fresh.length === 1 ? 'tips' : 'tips'} väntar.`}
            </p>
          </div>
          <TipNewsletterButton variant="link" />
        </div>
        {groups.fresh.length > 0 ? (
          <ul className="divide-y divide-default">
            {groups.fresh.map((it) => (
              <li key={it.id} id={`tips-${it.id}`} className="flex items-start gap-4 py-4">
                <div className="min-w-0 flex-1">
                  <ItemBody it={it} />
                </div>
                {canManage ? (
                  <div className="flex shrink-0 flex-col items-end gap-1 text-[12.5px]">
                    <button type="button" className="mx-btn mx-sm mx-primary" disabled={pending} onClick={() => run(() => setContentItemStatusAction(it.id, 'picked'))}>
                      Välj
                    </button>
                    <button type="button" className={QUIET} disabled={pending} onClick={() => run(() => setContentItemStatusAction(it.id, 'dismissed'))}>
                      Avfärda
                    </button>
                  </div>
                ) : null}
              </li>
            ))}
          </ul>
        ) : null}
      </section>

      {/* ── Förslag ur plattformen ────────────────────────────────────── */}
      <section id="forslag" className="space-y-4">
        <div className="border-b border-default pb-3">
          <h3 className={LABEL}>Förslag ur plattformen</h3>
          <p className="mt-1 text-[13px] text-foreground-muted">
            Kommande event de närmaste 30 dagarna och bolagsnytt som teamet publicerat. Inget kopieras förrän du lägger det i numret.
          </p>
        </div>
        {suggestions.length === 0 ? (
          <p className="text-[13px] text-foreground-subtle">Inga förslag just nu.</p>
        ) : (
          <ul className="divide-y divide-default">
            {suggestions.map((s) => (
              <li key={s.key} className="flex items-start gap-4 py-4">
                <div className="min-w-0 flex-1">
                  <div className="font-heading text-[15px] font-semibold text-foreground">{s.title}</div>
                  {s.text ? <p className="mt-1 max-w-prose whitespace-pre-line text-[13px] leading-relaxed text-foreground-muted">{s.text}</p> : null}
                  <div className="mt-1 flex flex-wrap items-center gap-x-3 text-[12px] text-foreground-subtle">
                    <span className={LABEL}>{CONTENT_ITEM_KIND_LABELS[s.kind]}</span>
                    <span>{formatStockholmDateTime(s.date)}</span>
                    <Link href={s.path} className={QUIET}>
                      Öppna
                    </Link>
                  </div>
                </div>
                {canManage ? (
                  <button type="button" className="mx-btn mx-sm" disabled={pending} onClick={() => run(() => pickContentSuggestionAction(s.key))}>
                    Lägg i numret
                  </button>
                ) : null}
              </li>
            ))}
          </ul>
        )}
      </section>

      {/* ── Tipssidan ─────────────────────────────────────────────────── */}
      <section id="tipssidan" className="space-y-4">
        <div className="border-b border-default pb-3">
          <h3 className={LABEL}>Tipssidan för partners och alumner</h3>
          <p className="mt-1 max-w-prose text-[13px] text-foreground-muted">
            En publik sida där den som inte har konto kan tipsa nyhetsbrevet. Namn och e-post är frivilliga; tipsen
            hamnar här som nya.
          </p>
        </div>
        {publicUrl ? (
          <div className="flex flex-wrap items-start gap-6">
            {qr ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={qr} alt="QR-kod till tipssidan" className="h-36 w-36 rounded-xl border border-default bg-movexum-vit p-2" />
            ) : null}
            <div className="min-w-0 space-y-2 text-[13px]">
              <a href={publicUrl} target="_blank" rel="noopener noreferrer" className={`break-all ${LINK}`}>
                {publicUrl}
              </a>
              <div className="flex flex-wrap gap-3">
                <button
                  type="button"
                  className={QUIET}
                  onClick={async () => {
                    try {
                      await navigator.clipboard.writeText(publicUrl);
                      setCopied(true);
                      window.setTimeout(() => setCopied(false), 1500);
                    } catch {
                      /* urklipp blockerat — länken syns ändå */
                    }
                  }}
                >
                  {copied ? 'Kopierad' : 'Kopiera länken'}
                </button>
                {qr ? (
                  <a className={QUIET} href={qr} download="tipssidan-qr.png">
                    Ladda ned QR-koden
                  </a>
                ) : null}
              </div>
            </div>
          </div>
        ) : (
          <p className="text-[13px] text-foreground-subtle">Länken kan inte visas — organisationen saknar en publik adress (slug).</p>
        )}
      </section>

      {/* ── Skickat / avfärdat ────────────────────────────────────────── */}
      <details className="group">
        <summary className={`cursor-pointer ${LABEL}`}>
          Skickat de senaste 90 dagarna ({groups.used.length})
        </summary>
        {usedByIssue.size === 0 ? (
          <p className="mt-3 text-[13px] text-foreground-subtle">Inga poster har gått ut i ett nummer än.</p>
        ) : (
          <div className="mt-3 space-y-5">
            {[...usedByIssue.entries()].map(([key, g]) => (
              <div key={key}>
                <div className="text-[13px] font-semibold text-foreground">
                  {key !== 'okant' ? (
                    <Link href={`/inflode/kampanjer/${key}`} className={LINK}>
                      {g.title}
                    </Link>
                  ) : (
                    g.title
                  )}
                </div>
                <ul className="mt-1 divide-y divide-default">
                  {g.items.map((it) => (
                    <li key={it.id} className="py-2 text-[13px] text-foreground-muted">
                      {it.title}
                      {it.used_at ? <span className="ml-2 text-foreground-subtle">{formatStockholmDateTime(it.used_at)}</span> : null}
                    </li>
                  ))}
                </ul>
              </div>
            ))}
          </div>
        )}
      </details>
      <details>
        <summary className={`cursor-pointer ${LABEL}`}>Avfärdade ({groups.dismissed.length})</summary>
        {groups.dismissed.length === 0 ? (
          <p className="mt-3 text-[13px] text-foreground-subtle">Inget avfärdat.</p>
        ) : (
          <ul className="mt-3 divide-y divide-default">
            {groups.dismissed.map((it) => (
              <li key={it.id} className="flex items-start gap-4 py-3">
                <div className="min-w-0 flex-1 text-[13px] text-foreground-muted">
                  <span className="text-foreground">{it.title}</span>
                  <ItemMeta it={it} />
                </div>
                {canManage ? (
                  <div className="flex shrink-0 gap-3 text-[12.5px]">
                    <button type="button" className={QUIET} disabled={pending} onClick={() => run(() => setContentItemStatusAction(it.id, 'new'))}>
                      Ta tillbaka
                    </button>
                    <button
                      type="button"
                      className={QUIET}
                      disabled={pending}
                      onClick={() => {
                        if (!confirm(`Ta bort "${it.title}" för gott?`)) return;
                        run(() => deleteContentItemAction(it.id));
                      }}
                    >
                      Ta bort
                    </button>
                  </div>
                ) : null}
              </li>
            ))}
          </ul>
        )}
      </details>
    </div>
  );
}
