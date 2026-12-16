'use client';

import Link from 'next/link';
import { forwardRef, useCallback, useEffect, useImperativeHandle, useRef, useState } from 'react';
import {
  CHAT_WORK_ITEM_LABEL,
  EMAIL_CAMPAIGN_STATUS_LABELS,
  chatWorkItemFromHref,
  chatWorkItemHref,
  type ChatWorkItem
} from '@platform/shared';
import { Icon } from '@/components/proto';
import { CampaignEditor } from '@/app/inflode/kampanjer/[id]/CampaignEditor';
import { CampaignStats } from '@/app/inflode/kampanjer/[id]/CampaignStats';
import { SurveyBuilder } from '@/components/surveys/SurveyBuilder';
import type { CampaignWorkspace, SurveyWorkspace } from '@/lib/chat-workspace/load.server';

/**
 * Panelen bredvid chatten för Marknadsverktygets poster (CLAUDE.md § 65):
 * ett utskick (inbjudan, påminnelse, nyhetsbrev …) eller en enkät visas och
 * redigeras här — med SAMMA editor som på postens egen sida, ingen kopia.
 * Att skicka, schemalägga och publicera är knappar i editorn som en människa
 * trycker på; chatten har inga sådana verktyg.
 *
 * - `reloadToken` ökar när chatten ändrat posten → underlaget läses om.
 * - `saveIfDirty` (via ref) sparar osparade ändringar innan chatten ändrar
 *   samma post, så att den ena inte skriver över den andra.
 */

export interface WorkItemPanelHandle {
  /** Sparar osparade ändringar. false = sparningen gick inte (felet visas i editorn). */
  saveIfDirty: () => Promise<boolean>;
  isDirty: () => boolean;
}

interface Props {
  item: ChatWorkItem;
  /** Ökar när chatten ändrat posten. */
  reloadToken: number;
  onClose: () => void;
  /** Byt post i panelen (t.ex. efter Duplicera). */
  onOpen: (item: ChatWorkItem) => void;
}

type Loaded = { kind: 'campaign'; data: CampaignWorkspace } | { kind: 'survey'; data: SurveyWorkspace };

const HEAD_BTN =
  'inline-flex h-8 items-center gap-1.5 rounded-lg px-2.5 text-[12.5px] font-medium text-foreground-muted transition hover:bg-canvas-muted hover:text-foreground disabled:cursor-not-allowed disabled:opacity-40';

export const WorkItemPanel = forwardRef<WorkItemPanelHandle, Props>(function WorkItemPanel({ item, reloadToken, onClose, onOpen }, ref) {
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [epoch, setEpoch] = useState(0);
  const [expanded, setExpanded] = useState(false);
  const [dirty, setDirty] = useState(false);
  const dirtyRef = useRef(false);
  const saveRef = useRef<(() => Promise<boolean>) | null>(null);
  const seq = useRef(0);

  const load = useCallback(
    async (remount: boolean) => {
      const mine = ++seq.current;
      setError(null);
      try {
        const res = await fetch(`/api/chat/workspace/${item.kind}/${encodeURIComponent(item.id)}`, { cache: 'no-store' });
        const body = (await res.json().catch(() => null)) as (Loaded & { error?: string }) | { error?: string } | null;
        if (mine !== seq.current) return;
        if (!res.ok || !body || !('data' in body)) {
          setError((body && 'error' in body && body.error) || 'Kunde inte öppna posten.');
          setLoaded(null);
        } else {
          setLoaded({ kind: body.kind, data: body.data } as Loaded);
          if (remount) {
            setEpoch((e) => e + 1);
            dirtyRef.current = false;
            setDirty(false);
          }
        }
      } catch {
        if (mine === seq.current) setError('Kunde inte nå servern. Kontrollera anslutningen och försök igen.');
      } finally {
        if (mine === seq.current) setLoading(false);
      }
    },
    [item.kind, item.id]
  );

  // Första läsningen och varje gång chatten ändrat posten.
  useEffect(() => {
    setLoading(true);
    void load(true);
  }, [load, reloadToken]);

  const registerSave = useCallback((fn: (() => Promise<boolean>) | null) => {
    saveRef.current = fn;
  }, []);
  const onDirtyChange = useCallback((d: boolean) => {
    dirtyRef.current = d;
    setDirty(d);
  }, []);

  useImperativeHandle(
    ref,
    () => ({
      saveIfDirty: async () => (dirtyRef.current && saveRef.current ? saveRef.current() : true),
      isDirty: () => dirtyRef.current
    }),
    []
  );

  // Osparat + stängd flik = förlorat arbete.
  useEffect(() => {
    if (!dirty) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty]);

  const close = () => {
    if (dirtyRef.current && !window.confirm('Du har osparade ändringar. Stänga ändå?')) return;
    onClose();
  };

  // Editorn ber om en annan post (Duplicera) eller att panelen stängs (Ta bort).
  const navigate = (path: string | null) => {
    const next = path ? chatWorkItemFromHref(path) : null;
    if (next) onOpen(next);
    else onClose();
  };
  // Editorn har sparat, schemalagt eller skickat: läs om underlaget (status,
  // schemaläggning, statistik) UTAN att montera om — annars hoppar fliken
  // tillbaka och fokus tappas vid varje Spara. Vyn byter själv från editor
  // till statistik när utskicket gått. Bara chattens ändringar monterar om.
  const refreshQuietly = () => void load(false);

  const campaign = loaded?.kind === 'campaign' ? loaded.data.campaign : null;
  const title =
    (campaign ? campaign.title || campaign.subject : loaded?.kind === 'survey' ? loaded.data.survey.name : '') || CHAT_WORK_ITEM_LABEL[item.kind];
  const status = campaign
    ? campaign.is_template
      ? 'Mall'
      : EMAIL_CAMPAIGN_STATUS_LABELS[campaign.status]
    : loaded?.kind === 'survey'
      ? loaded.data.survey.is_active
        ? 'Publicerad'
        : 'Opublicerad'
      : '';

  return (
    <section
      className={`flex min-h-0 min-w-0 flex-col bg-canvas ${
        expanded ? 'fixed inset-0 z-[70]' : 'fixed inset-0 z-[70] lg:static lg:z-auto lg:flex-1 lg:border-l lg:border-default'
      }`}
      aria-label={`${CHAT_WORK_ITEM_LABEL[item.kind]}: ${title}`}
      // Mobilens bottenmeny ligger kvar under panelen — ge den sin plats.
      style={{ paddingBottom: 'var(--mx-bnav-total, 0px)' }}
    >
      <header className="flex shrink-0 items-center gap-2 border-b border-default bg-surface px-3 py-2">
        <div className="min-w-0 flex-1">
          <h2 className="truncate font-heading text-[14px] font-semibold text-foreground" title={title}>
            {title}
          </h2>
          <div className="flex flex-wrap items-center gap-x-2 text-[11.5px] text-foreground-subtle">
            <span>{CHAT_WORK_ITEM_LABEL[item.kind]}</span>
            {status && <span>· {status}</span>}
            {dirty && <span className="text-movexum-morkorange dark:text-movexum-orange">· Osparade ändringar</span>}
          </div>
        </div>
        <Link href={chatWorkItemHref(item)} className={HEAD_BTN} title="Öppna i Marknadsverktyget">
          <Icon name="external" size={14} />
          <span className="hidden sm:inline">Marknadsverktyget</span>
        </Link>
        <button
          type="button"
          className={`${HEAD_BTN.replace('inline-flex ', '')} hidden lg:inline-flex`}
          onClick={() => setExpanded((v) => !v)}
          title={expanded ? 'Visa bredvid chatten' : 'Visa i helskärm'}
          aria-label={expanded ? 'Visa bredvid chatten' : 'Visa i helskärm'}
        >
          <Icon name="expand" size={14} />
        </button>
        <button type="button" className={HEAD_BTN} onClick={close} title="Stäng" aria-label="Stäng">
          <Icon name="x" size={14} />
        </button>
      </header>

      {error && (
        <div className="flex shrink-0 items-start gap-2 border-b border-default bg-movexum-pastell-orange px-4 py-2 text-[12.5px] text-movexum-morkorange" role="alert">
          <span className="min-w-0 flex-1">{error}</span>
          <button type="button" className="shrink-0 font-medium underline" onClick={() => void load(true)}>
            Försök igen
          </button>
        </div>
      )}

      <div className="min-h-0 flex-1 overflow-y-auto px-4 pt-4">
        {loading && !loaded ? (
          <p className="py-10 text-center text-[13px] text-foreground-subtle">Öppnar …</p>
        ) : loaded?.kind === 'campaign' ? (
          loaded.data.mode === 'editor' ? (
            <CampaignEditor
              key={`${loaded.data.campaign.id}:${epoch}`}
              campaign={loaded.data.campaign}
              staff={loaded.data.staff}
              events={loaded.data.events}
              surveys={loaded.data.surveys}
              orgName={loaded.data.orgName}
              replyToConfigured={loaded.data.replyToConfigured}
              logo={loaded.data.logo}
              meEmail={loaded.data.meEmail}
              embedded
              onChanged={refreshQuietly}
              onNavigate={navigate}
              registerSave={registerSave}
              onDirtyChange={onDirtyChange}
            />
          ) : (
            <CampaignStats
              key={`${loaded.data.campaign.id}:${epoch}`}
              campaign={loaded.data.campaign}
              recipients={loaded.data.recipients}
              embedded
              onNavigate={navigate}
              onChanged={refreshQuietly}
            />
          )
        ) : loaded?.kind === 'survey' ? (
          <div className="pb-4">
            <SurveyBuilder
              key={`${loaded.data.survey.id}:${epoch}`}
              survey={loaded.data.survey}
              embedded
              registerSave={registerSave}
              onDirtyChange={onDirtyChange}
              forEvent={loaded.data.forEvent}
              onOpenPath={navigate}
            />
            {!loaded.data.survey.is_template && (
              <p className="mt-4 text-[12.5px] text-foreground-subtle">
                Resultaten finns på{' '}
                <Link href={chatWorkItemHref(item)} className="text-link underline">
                  enkätens sida under Utvärdering
                </Link>
                .
              </p>
            )}
          </div>
        ) : null}
      </div>

      <footer className="shrink-0 border-t border-default bg-surface px-4 py-1.5 text-[11px] text-foreground-subtle">
        {item.kind === 'campaign'
          ? 'Chatten skapar och ändrar utkast. Att skicka och schemalägga gör du själv här.'
          : 'Chatten ändrar texter och frågor. Publicera och skicka ut gör du själv här — publicering kräver en bekräftelse.'}
      </footer>
    </section>
  );
});
