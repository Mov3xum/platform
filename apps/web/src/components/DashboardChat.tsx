'use client';

import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { ChatAttachment } from '@/lib/ai/chat-input';
import type {
  AgentActionReceipt,
  AgentActivityStep,
  ApprovalRequestRef,
  ChatFeedbackState,
  ChatMessageAttachment,
  GeneratedFileRef,
  InlineVisualRef,
  MeetingRequestRef,
  WebSearchSourceRef
} from '@platform/shared';
import {
  CHAT_ASSISTANT_NAME_MAX,
  DEFAULT_CHAT_ASSISTANT_NAME,
  validateChatAssistantName
} from '@platform/shared';
import { Icon } from '@/components/proto/Icon';
import { liveStatusLine } from '@/lib/live-status';
import VoiceInputButton from '@/components/VoiceInputButton';
import ChatHelpGuide from '@/components/ChatHelpGuide';
import PromptTips from '@/components/PromptTips';
import MessageFeedback, { type RateMessage } from '@/components/chat/MessageFeedback';
import { DeckCoverCard } from '@/components/documents/DeckCoverCard';
import BrandSvgImage from '@/components/BrandSvgImage';
import { embedSvgFonts, loadBrandFontCss, svgToDataUrl } from '@/lib/svg-fonts';
import {
  hasInterviewRequest,
  withInterviewRequest,
  type CommPromptGuide
} from '@/lib/communication/prompt-guide';
import { modelCostTier, modelLabel, type ModelMeta } from '@/lib/ai/models';
import type { Role } from '@platform/shared';
import { chatMarkdownToHtml, type CitationLink } from '@/lib/safe-html';
import { EXPORT_FORMAT_NAME, exportFormatsFor, isExportFormat } from '@/lib/documents/export';
import { formatStepDuration, groupTrailSteps, type TrailStep } from '@/lib/ai/step-detail';
import {
  CHAT_ATTACHMENT_MAX_FILE_BYTES,
  CHAT_ATTACHMENT_MAX_FILES,
  CHAT_IMAGE_ATTACHMENT_MIMES,
  chatAttachmentTypeLabel,
  chatWorkItemFromHref,
  collectThreadSources,
  hasSourceNumber,
  splitSourcesForDisplay,
  type ChatWorkItem,
  type SourceView
} from '@platform/shared';

// Markör som visas i slutet av den streamande texten. Injiceras i den redan
// säkert renderade HTML:en (chatMarkdownToHtml escapar all modell-text).
const STREAM_CURSOR =
  '<span class="ml-0.5 inline-block h-[1.05em] w-[2px] translate-y-[2px] animate-pulse bg-foreground-subtle align-middle" aria-hidden="true"></span>';

function withStreamCursor(html: string): string {
  return html.endsWith('</p>')
    ? `${html.slice(0, -4)}${STREAM_CURSOR}</p>`
    : html + STREAM_CURSOR;
}

// Källorna som ett svars källnummer ([3]) länkar till. Bara källor med ett
// sparat nummer: äldre svar numrerade varje sökning från 1, så ett nummer i
// deras text pekar inte säkert på rätt källa i listan.
function citationsFor(sources?: WebSearchSourceRef[]): CitationLink[] {
  return (sources ?? [])
    .filter((s) => hasSourceNumber(s))
    .map((s) => ({ n: s.n as number, url: s.url, title: s.title }));
}

const MAX_ATTACHMENTS = CHAT_ATTACHMENT_MAX_FILES;
const MAX_FILE_BYTES = CHAT_ATTACHMENT_MAX_FILE_BYTES;
// Format som skickas oförändrade till modellen. Andra bildformat (HEIC från
// iPhone, GIF, BMP, AVIF …) konverteras till JPEG i webbläsaren när den kan
// avkoda dem.
const SEND_IMAGE_MIMES: readonly string[] = CHAT_IMAGE_ATTACHMENT_MIMES;
const ACCEPT_TEXT = ['text/plain', 'text/markdown', 'text/csv', 'application/csv'];
const XLSX_MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
const DOCX_MIME = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
const PPTX_MIME = 'application/vnd.openxmlformats-officedocument.presentationml.presentation';
// Extraheras server-side via /api/chat/attachments.
const EXTRACT_MIMES = ['application/pdf', XLSX_MIME, 'application/vnd.ms-excel', DOCX_MIME, PPTX_MIME];
const ACCEPT_IMAGE_ATTR = 'image/*,.heic,.heif';
const ACCEPT_FILE_ATTR =
  'text/plain,text/markdown,text/csv,application/pdf,' +
  [XLSX_MIME, DOCX_MIME, PPTX_MIME].join(',') +
  ',.md,.csv,.txt,.pdf,.xlsx,.docx,.pptx,' +
  ACCEPT_IMAGE_ATTR;

interface UploadedFile extends ChatAttachment {
  uid: string;
  size: number;
}

// Meddelande som visas i UI:t — kan bära agent-genererade filer (chips) och
// det aktivitetsspår agenten utförde för svaret.
export interface UiMessage {
  role: 'user' | 'assistant';
  content: string;
  /** Bilagor användaren laddade upp i turen (namn/typ — aldrig texten). */
  attachments?: Array<Pick<ChatMessageAttachment, 'name' | 'mime' | 'kind' | 'truncated' | 'text_dropped'>>;
  generated_files?: GeneratedFileRef[];
  visuals?: InlineVisualRef[];
  steps?: AgentActivityStep[];
  /** Systemkvitto (§ 33.4): deterministiska kvitton på skrivningar i turen. */
  actions?: AgentActionReceipt[];
  /** Modellen som faktiskt svarade (per-turn-metadata, transparens art. 13). */
  model?: string;
  /** Agenten väntar på Godkänn/Avbryt inför en kritisk åtgärd (§ 33). */
  approval_request?: ApprovalRequestRef;
  /** Agenten har förberett mötesläget (§ 34) — "Starta mötet"-kort. */
  meeting_request?: MeetingRequestRef;
  /**
   * Webbkällor för svaret (§ 9.8), numrerade per tråd: numret står i
   * hakparentes i texten (länk till källan) och källorna listas under svaret.
   */
  sources?: WebSearchSourceRef[];
  /** Turen stoppades av användaren — texten är det som hann skrivas. */
  stopped?: boolean;
  /** Serverns tidsstämpel för meddelandet — nyckeln för tumme upp/ned (§ 9.10). */
  at?: string;
}

// Ett pågående verktygssteg under en streamande turn.
export interface LiveStep extends AgentActivityStep {
  id: string;
  running: boolean;
}

// Ett köat meddelande — skrivet medan en turn körs, körs när den är klar.
export interface QueuedItem {
  id: string;
  content: string;
}

const AUTO_MODEL_RECOMMENDATION =
  'Väljer själv efter frågan: den snabbaste modellen för enkla uppslag, den största för analys och rapporter.';

const MENU_GAP = 8; // avstånd mellan knapp och meny
const MENU_MARGIN = 12; // luft mot kanten som klipper
const MENU_MAX = 460;
const MENU_MIN = 150;

/**
 * Utrymmet (px) ovanför och under ett element innan en meny skulle klippas —
 * av fönstret eller av en förälder som scrollar/klipper (sidans vy ligger
 * under sidhuvudet, så fönstrets överkant räcker inte som gräns).
 */
function menuRoom(el: HTMLElement): { above: number; below: number } {
  const rect = el.getBoundingClientRect();
  let top = 0;
  let bottom = window.innerHeight;
  for (let p = el.parentElement; p; p = p.parentElement) {
    if (/(auto|scroll|hidden|clip)/.test(window.getComputedStyle(p).overflowY)) {
      const r = p.getBoundingClientRect();
      top = Math.max(top, r.top);
      bottom = Math.min(bottom, r.bottom);
    }
  }
  return { above: rect.top - top, below: bottom - rect.bottom };
}

/**
 * Chattens namnbricka (§ 73): svart bricka med namnet. Ett klick gör den till
 * ett textfält — Enter eller klick utanför sparar, Esc ångrar. Tomt namn ger
 * standardnamnet. Sparas på användarposten via route-handlern.
 */
function AssistantNameChip({ name, onRenamed }: { name: string; onRenamed: (name: string) => void }) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(name);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (editing) inputRef.current?.select();
  }, [editing]);

  async function save() {
    if (saving) return;
    const res = validateChatAssistantName(draft);
    if (!res.ok) {
      setError(res.error);
      return;
    }
    const next = res.name || DEFAULT_CHAT_ASSISTANT_NAME;
    if (next === name) {
      setEditing(false);
      setError(null);
      return;
    }
    setSaving(true);
    setError(null);
    try {
      const r = await fetch('/api/chat/assistant-name', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ name: res.name })
      });
      const body = (await r.json().catch(() => ({}))) as { name?: string; error?: string };
      if (!r.ok || !body.name) {
        setError(body.error || 'Namnet kunde inte sparas.');
        return;
      }
      onRenamed(body.name);
      setEditing(false);
    } catch {
      setError('Namnet kunde inte sparas. Kontrollera anslutningen.');
    } finally {
      setSaving(false);
    }
  }

  if (editing) {
    return (
      <div className="flex flex-col items-start gap-1.5">
        <span className="inline-flex h-9 items-center gap-2 rounded-full bg-foreground pl-3.5 pr-1.5 text-foreground-inverse shadow-sm shadow-movexum-svart/20">
          <Icon name="sparkle" size={13} />
          <input
            ref={inputRef}
            value={draft}
            maxLength={CHAT_ASSISTANT_NAME_MAX}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                void save();
              } else if (e.key === 'Escape') {
                setDraft(name);
                setError(null);
                setEditing(false);
              }
            }}
            onBlur={() => void save()}
            disabled={saving}
            aria-label="Chattens namn"
            placeholder={DEFAULT_CHAT_ASSISTANT_NAME}
            className="w-[9.5rem] bg-transparent text-[14px] font-semibold text-foreground-inverse placeholder:text-foreground-inverse/50 focus:outline-none"
          />
          <span className="rounded-full bg-foreground-inverse/15 px-2 py-0.5 text-[10.5px] font-medium">
            {saving ? 'Sparar…' : 'Enter'}
          </span>
        </span>
        {error ? (
          <span className="text-[12px] text-movexum-morkorange dark:text-movexum-orange">{error}</span>
        ) : (
          <span className="text-[12px] text-foreground-subtle">Döp din chatt. Lämna tomt för {DEFAULT_CHAT_ASSISTANT_NAME}.</span>
        )}
      </div>
    );
  }

  return (
    <button
      type="button"
      onClick={() => {
        setDraft(name);
        setEditing(true);
      }}
      className="group inline-flex h-9 items-center gap-2 self-start rounded-full bg-foreground px-3.5 text-[14px] font-semibold text-foreground-inverse shadow-sm shadow-movexum-svart/20 transition hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-movexum-pastell-lila dark:focus-visible:ring-movexum-morklila"
      title="Döp om din chatt"
      aria-label={`Chattens namn: ${name}. Klicka för att döpa om.`}
    >
      <Icon name="sparkle" size={13} />
      {name}
      <Icon name="pencil" size={11} className="-mr-0.5 opacity-0 transition group-hover:opacity-70 group-focus-visible:opacity-70" />
    </button>
  );
}

// Chippen i skrivrutan: en form, två lägen. Av = tunn kontur i grått; på =
// svart med vit text (i mörkt läge omvänt). Inga pastellfärger — samma
// uttryck som chattens namnbricka.
const CHIP_BASE =
  'inline-flex h-8 items-center gap-1.5 rounded-full px-3.5 text-[13px] font-medium transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-movexum-pastell-lila dark:focus-visible:ring-movexum-morklila';
const CHIP_OFF = 'border border-default text-foreground-muted hover:border-strong hover:text-foreground';
const CHIP_ON = 'border border-foreground bg-foreground text-foreground-inverse';
const ICON_BTN =
  'inline-flex h-8 w-8 items-center justify-center rounded-full text-foreground-muted transition hover:bg-canvas-muted hover:text-foreground disabled:cursor-not-allowed disabled:opacity-40';

/**
 * Modellväljare i komposern (§ 9.9). "Auto" låter `model-router` välja efter
 * frågans komplexitet; ett uttryckligt val blir startmodell (kedjan faller
 * ändå över vid kapacitetstak). `models` kommer från servern och följer
 * Mistrals egen modellista — aldrig en fast lista här.
 *
 * Menyn öppnas uppåt (komposern ligger oftast i botten) men aldrig högre än
 * utrymmet medger: höjden mäts när den öppnas och listan scrollar inom den,
 * så "Auto" överst alltid går att nå. Finns det mer plats under knappen
 * öppnas menyn nedåt.
 */
function ModelPicker({
  models,
  value,
  hasImages,
  onChange
}: {
  models: ModelMeta[];
  value: string;
  hasImages: boolean;
  onChange: (id: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [layout, setLayout] = useState({ below: false, maxHeight: 320 });
  const rootRef = useRef<HTMLDivElement>(null);
  const current = models.find((m) => m.id === value);

  useEffect(() => {
    if (!open) return;
    function onDown(e: MouseEvent) {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) setOpen(false);
    }
    function onKey(e: KeyboardEvent) {
      if (e.key === 'Escape') setOpen(false);
    }
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  useLayoutEffect(() => {
    if (!open) return;
    function measure() {
      if (!rootRef.current) return;
      const room = menuRoom(rootRef.current);
      const above = room.above - MENU_GAP - MENU_MARGIN;
      const below = room.below - MENU_GAP - MENU_MARGIN;
      const placeBelow = above < 240 && below > above;
      setLayout({
        below: placeBelow,
        maxHeight: Math.max(MENU_MIN, Math.min(MENU_MAX, placeBelow ? below : above))
      });
    }
    measure();
    window.addEventListener('resize', measure);
    return () => window.removeEventListener('resize', measure);
  }, [open]);

  function pick(id: string) {
    onChange(id);
    setOpen(false);
  }

  const optionBase =
    'group flex w-full items-start gap-3 rounded-xl px-3 py-2.5 text-left transition disabled:cursor-not-allowed disabled:opacity-40';

  // Markeringen är en ring som fylls — samma uttryck som chattens övriga
  // val: svart, vitt och grått, ingen färg som inte betyder något.
  function Dot({ on }: { on: boolean }) {
    return (
      <span
        aria-hidden
        className={`mt-[3px] flex h-4 w-4 shrink-0 items-center justify-center rounded-full border transition ${
          on ? 'border-foreground bg-foreground' : 'border-strong group-hover:border-foreground-muted'
        }`}
      >
        {on && <span className="h-1.5 w-1.5 rounded-full bg-surface" />}
      </span>
    );
  }

  return (
    <div ref={rootRef} className="relative">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-haspopup="listbox"
        aria-expanded={open}
        className={`${CHIP_BASE} ${open || current ? CHIP_ON : CHIP_OFF}`}
        title={
          current
            ? `Modell: ${current.label} — ${current.recommendation}`
            : `Modell: Auto — ${AUTO_MODEL_RECOMMENDATION}`
        }
      >
        <Icon name="zap" size={13} />
        <span className="min-w-[2.5rem] text-left">{current ? current.label : 'Auto'}</span>
        <Icon name="chevdown" size={10} className={`transition ${open ? 'rotate-180' : ''}`} />
      </button>

      {open && (
        <div
          role="listbox"
          aria-label="Välj AI-modell"
          style={{ maxHeight: layout.maxHeight }}
          className={`mx-pop-in absolute left-0 z-20 flex w-[320px] max-w-[calc(100vw-2rem)] flex-col overflow-hidden rounded-[20px] border border-default bg-surface shadow-2xl shadow-movexum-svart/15 ${
            layout.below ? 'top-full mt-2' : 'bottom-full mb-2'
          }`}
        >
          <div className="shrink-0 px-4 pb-2 pt-3.5">
            <p className="text-[10.5px] font-semibold uppercase tracking-[0.12em] text-foreground-subtle">
              Modell
            </p>
            <p className="mt-0.5 font-heading text-[15px] font-semibold text-foreground">Vem svarar härnäst?</p>
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-1.5 pb-1.5">
            <button
              type="button"
              role="option"
              aria-selected={!current}
              onClick={() => pick('')}
              className={`${optionBase} ${!current ? 'bg-canvas-muted' : 'hover:bg-canvas-subtle'}`}
            >
              <Dot on={!current} />
              <span className="min-w-0 flex-1">
                <span className="flex items-baseline gap-2 text-[13.5px] font-semibold text-foreground">
                  Auto
                  <span className="text-[11px] font-medium text-foreground-subtle">Rekommenderas</span>
                </span>
                <span className="block text-[12px] leading-snug text-foreground-subtle">
                  {AUTO_MODEL_RECOMMENDATION}
                </span>
              </span>
            </button>
            <div className="mx-3 my-1 border-t border-default" />
            {models.map((m) => {
              const selected = m.id === value;
              const noVision = hasImages && !m.supportsVision;
              const tier = modelCostTier(m);
              const price = `$${m.priceInPerMillion.toFixed(2)}/$${m.priceOutPerMillion.toFixed(2)} per 1M tokens (in/ut)`;
              return (
                <button
                  key={m.id}
                  type="button"
                  role="option"
                  aria-selected={selected}
                  disabled={noVision}
                  onClick={() => pick(m.id)}
                  className={`${optionBase} ${selected ? 'bg-canvas-muted' : 'hover:bg-canvas-subtle'}`}
                  title={
                    noVision
                      ? 'Stödjer inte bilder — ta bort bilden eller välj en modell som stödjer bilder'
                      : m.version
                        ? `Aktuell version hos Mistral: ${m.version}`
                        : undefined
                  }
                >
                  <Dot on={selected} />
                  <span className="min-w-0 flex-1">
                    <span className="flex items-center justify-between gap-2">
                      <span className="truncate text-[13.5px] font-semibold text-foreground">{m.label}</span>
                      {m.priceKnown && (
                        <span
                          className="flex shrink-0 items-center gap-[3px]"
                          title={`Kostnadsnivå ${tier} av 3 · ${price}`}
                          aria-label={`Kostnadsnivå ${tier} av 3`}
                        >
                          {[1, 2, 3].map((i) => (
                            <span
                              key={i}
                              className={`h-1.5 w-1.5 rounded-full ${i <= tier ? 'bg-foreground' : 'bg-foreground/15'}`}
                            />
                          ))}
                        </span>
                      )}
                    </span>
                    <span className="block text-[12px] leading-snug text-foreground-subtle">
                      {noVision ? 'Stödjer inte bilder.' : m.recommendation}
                      {m.supportsVision && !noVision ? ' · Läser bilder' : ''}
                    </span>
                  </span>
                </button>
              );
            })}
          </div>
          <p className="shrink-0 border-t border-default px-4 py-2.5 text-[11px] leading-snug text-foreground-subtle">
            Följer Mistrals aktuella modeller (EU). Är en modell överbelastad tar nästa över.
          </p>
        </div>
      )}
    </div>
  );
}

// Aktivitetsspår: en rad per verktygssteg med vad agenten gör ("Sammanställer
// kapitalrundorna"), vilket verktyg som körs, hur (fält/filter/aggregat) och
// vad det gav (antal rader, körtid). Live medan turen körs; under färdiga svar
// ihopfällt bakom en sammanfattning. Identiska steg i följd slås ihop (×N).
// Statusraden medan svaret tas fram: EN rad som byts ut (verktyget som körs,
// annars det modellen resonerar om). Hela listan finns under det färdiga
// svaret. Texten är ren text — aldrig HTML.
function LiveStatus({
  steps,
  thought,
  status
}: {
  steps: LiveStep[];
  thought: string;
  status: string;
}) {
  const line = liveStatusLine({ steps, thought, status });
  return (
    // Fast höjd och full bredd: raden byter text utan att något runt den flyttar sig.
    <div className="flex h-[22px] w-full items-center gap-2 text-[13px] leading-snug text-foreground-subtle" aria-live="polite">
      <span
        className="h-3 w-3 shrink-0 animate-spin rounded-full border border-foreground-subtle border-t-transparent"
        aria-hidden
      />
      {/* key byter rad i stället för att lägga till en — den nya tonar in. */}
      <span key={line.key} className="mx-fadein min-w-0 flex-1 truncate">
        <span className={line.kind === 'thought' ? 'italic' : 'text-foreground-muted'}>{line.text}</span>
        {line.meta && <span className="ml-1.5 text-[11.5px] tabular-nums">{line.meta}</span>}
      </span>
      {line.stepCount > 1 && (
        <span className="shrink-0 text-[11.5px] tabular-nums" title="Antal steg hittills i svaret">
          steg {line.stepCount}
        </span>
      )}
    </div>
  );
}

// Stoppknappen ligger på en egen rad under statusraden/svaret, vänsterställd —
// den står still när resonemanget byter text (den satt tidigare sist på
// statusraden och flyttade sig med textens längd).
function StopButton({ onStop }: { onStop: () => void }) {
  return (
    <div className="mt-2">
      <button
        type="button"
        onClick={onStop}
        className="inline-flex items-center gap-1.5 rounded-full border border-default px-3 py-1 text-[12px] font-medium text-foreground-muted transition hover:border-strong hover:text-foreground focus:outline-none focus:ring-2 focus:ring-movexum-pastell-lila dark:focus:ring-movexum-morklila"
      >
        <span className="h-2 w-2 rounded-[2px] bg-current" aria-hidden />
        Stoppa
      </button>
    </div>
  );
}

function ActivityTrail({ items, collapsed = false }: { items: TrailStep[]; collapsed?: boolean }) {
  if (items.length === 0) return null;
  const list = (
    <ul className="flex flex-col gap-1.5">
      {groupTrailSteps(items).map((s, i) => {
        const meta = [s.detail, s.running ? undefined : s.result, formatStepDuration(s.ms)].filter(Boolean);
        return (
          <li key={i} className="flex items-start gap-2 text-[12.5px] leading-snug text-foreground-subtle">
            <span className="mt-[3px] inline-flex h-3 w-3 shrink-0 items-center justify-center">
              {s.running ? (
                <span
                  className="h-3 w-3 animate-spin rounded-full border border-foreground-subtle border-t-transparent"
                  aria-hidden
                />
              ) : (
                <Icon name={s.ok === false ? 'x' : 'check'} size={12} />
              )}
            </span>
            <span className="min-w-0">
              <span className="text-foreground-muted">{s.label}</span>
              {s.count > 1 && <span className="tabular-nums"> ×{s.count}</span>}
              {s.tool && <span className="ml-1.5 text-[11px] opacity-80">{s.tool}</span>}
              {meta.length > 0 && <span className="block text-[11.5px] tabular-nums">{meta.join(' · ')}</span>}
            </span>
          </li>
        );
      })}
    </ul>
  );
  if (!collapsed) return <div className="mb-2">{list}</div>;
  const failed = items.filter((s) => s.ok === false).length;
  return (
    <details className="mb-2 text-[12.5px] text-foreground-subtle">
      <summary className="cursor-pointer select-none">
        {items.length === 1 ? '1 steg' : `${items.length} steg`}
        {failed > 0 && ` · ${failed} misslyckades`}
      </summary>
      <div className="mt-1.5">{list}</div>
    </details>
  );
}

type DetectedKind = 'image' | 'text' | 'extract';

function detectFile(file: File): { mime: string; kind: DetectedKind } | null {
  const mime = (file.type || '').toLowerCase();
  const ext = file.name.toLowerCase().split('.').pop() ?? '';
  if (mime.startsWith('image/') || ext === 'heic' || ext === 'heif') {
    return { mime: mime || `image/${ext}`, kind: 'image' };
  }
  // Filändelsen först för textformat: Windows rapporterar .csv som
  // application/vnd.ms-excel när Excel är installerat.
  if (ext === 'md' || ext === 'markdown') return { mime: 'text/markdown', kind: 'text' };
  if (ext === 'csv') return { mime: 'text/csv', kind: 'text' };
  if (ext === 'txt') return { mime: 'text/plain', kind: 'text' };
  if (EXTRACT_MIMES.includes(mime)) return { mime, kind: 'extract' };
  if (ACCEPT_TEXT.includes(mime)) return { mime, kind: 'text' };
  if (ext === 'pdf') return { mime: 'application/pdf', kind: 'extract' };
  if (ext === 'xlsx') return { mime: XLSX_MIME, kind: 'extract' };
  if (ext === 'docx') return { mime: DOCX_MIME, kind: 'extract' };
  if (ext === 'pptx') return { mime: PPTX_MIME, kind: 'extract' };
  return null;
}

/**
 * PDF/Excel/Word/PowerPoint → text via route-handlern (fetch, inte server
 * action — fungerar även i en flik som laddades före en deploy).
 */
async function extractOnServer(
  file: File
): Promise<{ text: string; mime: string; truncated: boolean } | { error: string }> {
  const form = new FormData();
  form.append('file', file, file.name);
  let res: Response;
  try {
    res = await fetch('/api/chat/attachments', { method: 'POST', body: form });
  } catch {
    return { error: `${file.name}: kunde inte nå servern — kontrollera uppkopplingen.` };
  }
  let body: { text?: string; mime?: string; truncated?: boolean; error?: string } = {};
  try {
    body = (await res.json()) as typeof body;
  } catch {
    return {
      error:
        res.status === 413
          ? `${file.name} är för stor att ladda upp.`
          : `${file.name}: kunde inte läsa filen (HTTP ${res.status}).`
    };
  }
  if (!res.ok || !body.text) return { error: body.error || `${file.name}: kunde inte läsa filen.` };
  return { text: body.text, mime: body.mime || file.type, truncated: body.truncated === true };
}

/**
 * Läser en textfil som UTF-8, med Windows-1252 som reserv — svenska
 * CSV-exporter från Excel är ofta inte UTF-8, och å/ä/ö blev då "�".
 */
async function readAsText(file: File): Promise<string> {
  const buf = await file.arrayBuffer();
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(buf).replace(/^\uFEFF/, '');
  } catch {
    return new TextDecoder('windows-1252').decode(buf);
  }
}

function readAsDataUrl(file: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onerror = () => reject(r.error || new Error('Kunde inte läsa filen'));
    r.onload = () => resolve(String(r.result || ''));
    r.readAsDataURL(file);
  });
}

const IMAGE_MAX_DIM = 1600;
const IMAGE_COMPRESS_THRESHOLD = 700 * 1024;

async function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('Kunde inte läsa bilden'));
    img.src = src;
  });
}

/**
 * Gör bilden redo för modellen: små PNG/JPEG/WebP skickas som de är; stora
 * skalas ned, och andra format (HEIC, GIF, BMP …) konverteras till JPEG.
 * Mime-typen följer ALLTID det som faktiskt skickas (servern avvisar en
 * data-URL vars typ inte stämmer). Transparens läggs mot vit bakgrund så en
 * PNG-logotyp inte blir svart i JPEG.
 */
async function prepareImage(
  file: File,
  mime: string
): Promise<{ dataUrl: string; size: number; mime: string }> {
  if (SEND_IMAGE_MIMES.includes(mime) && file.size <= IMAGE_COMPRESS_THRESHOLD) {
    const dataUrl = await readAsDataUrl(file);
    return { dataUrl, size: file.size, mime };
  }
  const objectUrl = URL.createObjectURL(file);
  try {
    let img: HTMLImageElement;
    try {
      img = await loadImage(objectUrl);
    } catch {
      throw new Error(
        `${file.name}: webbläsaren kan inte öppna bildformatet. Spara den som JPG eller PNG och försök igen.`
      );
    }
    const scale = Math.min(1, IMAGE_MAX_DIM / Math.max(img.naturalWidth || img.width, img.naturalHeight || img.height));
    const w = Math.max(1, Math.round((img.naturalWidth || img.width) * scale));
    const h = Math.max(1, Math.round((img.naturalHeight || img.height) * scale));
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error(`${file.name}: kunde inte bearbeta bilden.`);
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, w, h);
    ctx.drawImage(img, 0, 0, w, h);
    const blob: Blob = await new Promise((resolve, reject) => {
      canvas.toBlob(
        (b) => (b ? resolve(b) : reject(new Error(`${file.name}: komprimeringen misslyckades.`))),
        'image/jpeg',
        0.85
      );
    });
    // Behåll originalet om det redan är ett skickbart format och mindre.
    if (SEND_IMAGE_MIMES.includes(mime) && blob.size >= file.size && file.size <= MAX_FILE_BYTES) {
      return { dataUrl: await readAsDataUrl(file), size: file.size, mime };
    }
    return { dataUrl: await readAsDataUrl(blob), size: blob.size, mime: 'image/jpeg' };
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(0)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

// ── Inline-visualiseringar (diagram/nyckeltal) ──────────────────────────────
// SVG:n kommer redan escapad/cappad från servern (render_visual). Den visas
// som bild via `BrandSvgImage` (ingen dangerouslySetInnerHTML) och rastreras
// klient-side till PNG/JPEG vid nedladdning. I båda fallen bäddas Sora och
// Nunito Sans in först (`lib/svg-fonts.ts`) — en SVG-bild når inte sidans
// typsnitt och skulle annars visas i Arial.

function visualFilename(title: string | undefined, ext: string): string {
  const slug =
    (title || 'visualisering')
      .toLowerCase()
      .normalize('NFKD')
      .replace(/[̀-ͯ]/g, '')
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 60) || 'visualisering';
  return `${slug}-${new Date().toISOString().slice(0, 10)}.${ext}`;
}

// Rastrerar SVG:n till PNG/JPEG i 2x-upplösning och triggar nedladdning.
// Vit bakgrund fylls alltid (JPEG saknar alfakanal; SVG:n är redan vit).
async function downloadVisualImage(v: InlineVisualRef, format: 'png' | 'jpeg'): Promise<void> {
  const img = await loadImage(svgToDataUrl(embedSvgFonts(v.svg, await loadBrandFontCss())));
  // Vänta in de inbäddade typsnitten innan bilden ritas på canvasen.
  await img.decode().catch(() => undefined);
  const scale = 2;
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(v.width * scale);
  canvas.height = Math.round(v.height * scale);
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Kunde inte skapa bilden');
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
  const blob: Blob = await new Promise((resolve, reject) => {
    canvas.toBlob(
      (b) => (b ? resolve(b) : reject(new Error('Kunde inte skapa bilden'))),
      format === 'png' ? 'image/png' : 'image/jpeg',
      0.92
    );
  });
  const url = URL.createObjectURL(blob);
  try {
    const a = document.createElement('a');
    a.href = url;
    a.download = visualFilename(v.title, format === 'png' ? 'png' : 'jpg');
    document.body.appendChild(a);
    a.click();
    a.remove();
  } finally {
    setTimeout(() => URL.revokeObjectURL(url), 2000);
  }
}

const DOC_ICON: Record<string, string> = {
  pptx: 'image',
  xlsx: 'doc',
  docx: 'doc',
  pdf: 'doc',
  other: 'doc'
};

export interface DashboardAgent {
  id: string;
  name: string;
  description?: string;
  category: 'ai_per_startup' | 'ai_system_wide' | string;
  runs?: number;
  /** Skrivhjälp för Kommunikationsportalens agenter (§ 62.7). */
  promptGuide?: CommPromptGuide;
}

export interface DashboardConnector {
  kind: 'builtin' | 'mcp';
  id: string;
  name: string;
  blurb?: string;
}

// En händelse i den verksamhetsövergripande aktivitetsloggen. Innehåller bara
// PII-fri metadata (titel, bolagsnamn, typ, tidpunkt) — samma data som
// /aktivitet redan visar för behöriga roller.
export interface DashboardActivity {
  id: string;
  title: string;
  kind?: string;
  type?: string;
  created: string;
  startupName?: string;
  startupId?: string;
  toolIcon?: string;
  /** Egen länk (systemloggrader: årshjulet, modul-admin …). Vinner över startupId. */
  href?: string;
  /** Ikonnamn satt av servern (systemloggrader). */
  icon?: string;
  /** Vem som utförde åtgärden — visas som tooltip. */
  actorName?: string;
  /** true när åtgärden gjordes av AI-agenten i chatten (art. 13-transparens). */
  viaAgent?: boolean;
}

// Relativ, svensk tidsangivelse ("nyss", "2 tim sedan", "igår"). `now` skickas
// in explicit (Date.now() efter mount) — beräknas den under server-renderingen
// skiljer sig texten från klientens hydrering (klockskev/minutgräns/tidszon)
// och React kastar hydration-fel #418 ("text mismatch") som klientrenderar om
// hela trädet.
function relativeTime(iso: string, now: number): string {
  const then = new Date(iso).getTime();
  if (Number.isNaN(then)) return '';
  const diff = Math.max(0, now - then);
  const min = Math.round(diff / 60000);
  if (min < 1) return 'nyss';
  if (min < 60) return `${min} min sedan`;
  const hrs = Math.round(min / 60);
  if (hrs < 24) return `${hrs} tim sedan`;
  const days = Math.round(hrs / 24);
  if (days === 1) return 'igår';
  if (days < 7) return `${days} dgr sedan`;
  return new Date(iso).toLocaleDateString('sv-SE', { day: 'numeric', month: 'short' });
}

// Ikon per aktivitetstyp/-sort. Färgtonen är medvetet neutral (samma diskreta
// paper-yta för alla) — bara ikonen skiljer typerna åt, så loggen blir lugn.
const ACTIVITY_SWATCH = 'bg-canvas-muted text-foreground-subtle';

function activityVisual(act: DashboardActivity): { icon: string; swatch: string } {
  let icon = 'dot';
  if (act.icon) icon = act.icon;
  else if (act.kind === 'tool_run') icon = 'sparkle';
  else if (act.kind === 'integration_sync') icon = 'cloud';
  else if (act.kind === 'workshop_run' || act.kind === 'workshop_assignment') icon = 'cap';
  else if (act.kind === 'mission') icon = 'flow';
  else
    switch (act.type) {
      case 'meeting':
        icon = 'calendar';
        break;
      case 'call':
        icon = 'people';
        break;
      case 'email':
        icon = 'inbox';
        break;
      case 'task':
        icon = 'check';
        break;
      case 'workshop':
        icon = 'cap';
        break;
    }
  return { icon, swatch: ACTIVITY_SWATCH };
}

interface Props {
  className?: string;
  agents?: DashboardAgent[];
  connectors?: DashboardConnector[];
  activities?: DashboardActivity[];
  /** Inloggad användares roller — styr vilka delar hjälp-guiden visar (§ 33.3). */
  userRoles?: Role[];
  greeting?: string;
  /** Vad användaren döpt chatten till (§ 73). */
  assistantName?: string;
  /** Förifylld text i rutan (länk `?q=`, § 62). Skickas aldrig automatiskt. */
  initialInput?: string;
  // Kontrollerade props (ChattWorkspace äger tillståndet)
  messages: UiMessage[];
  isPending: boolean;
  error: string | null;
  activeAgent: DashboardAgent | null;
  // Modellval (§ 9.9): '' = automatiskt efter frågans komplexitet, annars ett
  // id ur `models`. Ägs av ChattWorkspace så att ÄVEN Godkänn-/mötesturer
  // följer valet.
  model?: string;
  /** Aktuella modeller (från servern — följer Mistrals egen modellista). */
  models: ModelMeta[];
  onModelChange?: (model: string) => void;
  // Live-aktivitetsspår för den pågående turen (streaming).
  liveSteps?: LiveStep[];
  // Svaret medan det strömmas in token-för-token (löpande utskrift).
  liveText?: string;
  // Modellens resonemang sedan senaste steget (visas som EN rad som byts ut).
  liveThought?: string;
  // Lägesrad från servern medan turen förbereds.
  liveStatus?: string;
  // Webbkällor som sökts fram hittills i den pågående turen.
  liveSources?: WebSearchSourceRef[];
  // Stoppar den pågående turen. Utan den visas ingen stoppknapp.
  onStop?: () => void;
  // Meddelanden som köats medan en turn körs (körs när den blir klar).
  queued?: QueuedItem[];
  // Ändras när en annan tråd öppnas → återställ scroll-läget till botten.
  resetSignal?: string;
  onPickAgent: (a: DashboardAgent | null) => void;
  onReset: () => void;
  onSubmit: (
    text: string,
    opts: { attachments: ChatAttachment[] }
  ) => void;
  onDownload: (file: GeneratedFileRef) => void;
  // Dokument i chatten (§ 64): öppna dokumentet i panelen bredvid chatten.
  onOpenFile?: (file: GeneratedFileRef) => void;
  // Senaste läget per dokument (filnamn, förhandsbild, version) — kortet i en
  // äldre tur visar då dokumentet som det ser ut NU.
  fileOverrides?: Record<string, GeneratedFileRef>;
  // Dokumentet som är öppet i panelen (markeras i sitt kort).
  openFileId?: string | null;
  /**
   * Öppnar ett utskick eller en enkät i panelen bredvid chatten (§ 65) —
   * kvittots "Öppna" visar då posten här i stället för att lämna chatten.
   */
  onOpenWorkItem?: (item: ChatWorkItem) => void;
  /** Posten som är öppen i panelen just nu. */
  openWorkItem?: ChatWorkItem | null;
  // Ta bort ett ännu icke-körat köat meddelande.
  onCancelQueued?: (id: string) => void;
  // Svar på agentens godkännandefråga (Godkänn/Avbryt-knapparna, § 33).
  onApproval?: (approved: boolean) => void;
  // Öppna mötesläget (§ 34) — chip i komposern.
  onOpenMeeting?: () => void;
  // Starta mötesläget från agentens möteskort (`start_meeting`, § 34).
  onStartMeeting?: (req: MeetingRequestRef) => void;
  /** Den inloggades tumme upp/ned per svar (nyckel = svarets `at`, § 9.10). */
  feedback?: Record<string, ChatFeedbackState>;
  /** Sparar tumme upp/ned på ett svar. Utan den visas inga tummar. */
  onFeedback?: (messageAt: string, ...args: Parameters<RateMessage>) => ReturnType<RateMessage>;
}

const AGENT_TONES = [
  { swatch: 'bg-movexum-pastell-lila text-movexum-morklila' },
  { swatch: 'bg-movexum-pastell-bla text-movexum-djupbla' },
  { swatch: 'bg-movexum-pastell-gron text-movexum-morkgron' },
  { swatch: 'bg-movexum-pastell-gul text-movexum-morkgul' },
  { swatch: 'bg-movexum-pastell-orange text-movexum-morkorange' }
];

function toneFor(id: string) {
  let h = 0;
  for (let i = 0; i < id.length; i++) h = (h * 31 + id.charCodeAt(i)) >>> 0;
  return AGENT_TONES[h % AGENT_TONES.length];
}

export default function DashboardChat({
  className = '',
  agents = [],
  connectors = [],
  activities = [],
  userRoles = [],
  greeting,
  assistantName: initialAssistantName = DEFAULT_CHAT_ASSISTANT_NAME,
  initialInput = '',
  messages,
  isPending,
  error,
  activeAgent,
  model = '',
  models,
  onModelChange,
  liveSteps = [],
  liveText = '',
  liveThought = '',
  liveStatus = '',
  liveSources = [],
  onStop,
  queued = [],
  resetSignal,
  onPickAgent,
  onReset,
  onSubmit,
  onDownload,
  onOpenFile,
  onOpenWorkItem,
  openWorkItem,
  fileOverrides,
  openFileId,
  onCancelQueued,
  onApproval,
  onOpenMeeting,
  onStartMeeting,
  feedback,
  onFeedback
}: Props) {
  const [input, setInput] = useState(initialInput);
  // Chattens namn (§ 73) — ändras direkt i startvyn.
  const [assistantName, setAssistantName] = useState(initialAssistantName);
  // Hjälp-guiden ("Vad kan chatten göra?") — rollspecifik, § 33.3.
  const [showGuide, setShowGuide] = useState(false);
  // Skrivtips för den valda agenten (§ 62.7): hopfällda tills användaren
  // fäller ut dem i chattrutan.
  const [tipsOpen, setTipsOpen] = useState(false);
  const [showAssistants, setShowAssistants] = useState(false);
  const [attachments, setAttachments] = useState<UploadedFile[]>([]);
  const [localError, setLocalError] = useState<string | null>(null);
  const [isProcessingFiles, setIsProcessingFiles] = useState(false);
  const [isDraggingFiles, setIsDraggingFiles] = useState(false);
  // Fullskärmsvy för en inline-visualisering (stort över hela ytan).
  const [lightbox, setLightbox] = useState<InlineVisualRef | null>(null);
  // Aktivitetsloggen visar de fem senaste; "Visa fler" utökar stegvis så att
  // hela historiken kan läsas som en logg utan att startvyn blir lång.
  const ACTIVITY_STEP = 15;
  const [visibleActivities, setVisibleActivities] = useState(5);
  // Klockan för relativa tider sätts först EFTER mount: servern och klienten
  // renderar då exakt samma text ("") vid hydreringen, och tiderna fylls i
  // direkt därefter. Se kommentaren vid `relativeTime`.
  const [clockNow, setClockNow] = useState<number | null>(null);
  useEffect(() => {
    setClockNow(Date.now());
  }, []);

  const inputRef = useRef<HTMLTextAreaElement>(null);
  // Förifylld fråga från en länk: fokusera rutan med markören sist.
  useEffect(() => {
    if (!initialInput) return;
    const el = inputRef.current;
    if (!el) return;
    el.focus();
    el.setSelectionRange(initialInput.length, initialInput.length);
    // Bara vid första monteringen.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  // Ny agent → skrivtipsen fälls ihop igen.
  const activeAgentId = activeAgent?.id ?? null;
  useEffect(() => {
    setTipsOpen(false);
  }, [activeAgentId]);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const imageInputRef = useRef<HTMLInputElement>(null);
  const bottomRef = useRef<HTMLDivElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  // "Fäst vid botten" — auto-scrollar bara när användaren redan är nära botten.
  // Scrollar hen uppåt (för att läsa/jämföra) låter vi vyn vara kvar där medan
  // svaret strömmar in, och visar en "till senaste"-knapp i stället.
  const [stickToBottom, setStickToBottom] = useState(true);

  const isActive = messages.length > 0 || isPending;
  const shownError = localError || error;
  // Bara aktuella modeller räknas som ett val (ett sparat val på en modell
  // Mistral avvecklat → Auto).
  const selectedMeta = models.find((m) => m.id === model);
  const selectedModel = selectedMeta ? selectedMeta.id : '';
  const hasImageAttachment = attachments.some((a) => a.kind === 'image');
  const promptGuide = activeAgent?.promptGuide;
  const showTips = Boolean(promptGuide) && tipsOpen;

  function autoGrow() {
    const el = inputRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 160)}px`;
  }

  useEffect(() => {
    autoGrow();
  }, [input]);

  // Källnummer i den strömmande texten: trådens tidigare källor (en
  // följdfråga kan hänvisa till dem) plus de som sökts fram i turen.
  const liveCitations = citationsFor([...collectThreadSources(messages), ...liveSources]);

  // Auto-scroll bara om användaren är "fäst" vid botten. Streamande text
  // använder instant scroll (smooth slåss med token-flödet och rycker).
  useEffect(() => {
    if (!stickToBottom) return;
    requestAnimationFrame(() => {
      bottomRef.current?.scrollIntoView({ block: 'end' });
    });
  }, [messages.length, isPending, liveText, queued.length, stickToBottom]);

  // Uppdaterar "fäst vid botten" när användaren scrollar. ~120 px tolerans så
  // små avvikelser fortfarande räknas som "vid botten".
  function onScroll() {
    const el = scrollRef.current;
    if (!el) return;
    const distanceFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
    setStickToBottom(distanceFromBottom < 120);
  }

  function scrollToBottom() {
    setStickToBottom(true);
    requestAnimationFrame(() => {
      bottomRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
    });
  }

  // Byte av tråd (eller ny chatt) → börja om fäst vid botten.
  useEffect(() => {
    setStickToBottom(true);
  }, [resetSignal]);

  // Stäng fullskärmsvyn med Escape.
  useEffect(() => {
    if (!lightbox) return;
    function onKey(e: KeyboardEvent) {
      if (e.key === 'Escape') setLightbox(null);
    }
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [lightbox]);

  async function addFiles(files: FileList | File[]) {
    const list = Array.from(files);
    if (list.length === 0) return;
    setLocalError(null);

    const remaining = MAX_ATTACHMENTS - attachments.length;
    if (remaining <= 0) {
      setLocalError(`Max ${MAX_ATTACHMENTS} bilagor per meddelande.`);
      return;
    }
    const accepted = list.slice(0, remaining);
    const errors: string[] = [];
    if (list.length > remaining) {
      errors.push(`Endast ${remaining} fil(er) till — max ${MAX_ATTACHMENTS} totalt.`);
    }

    setIsProcessingFiles(true);
    try {
      const next: UploadedFile[] = [];
      for (const file of accepted) {
        const detected = detectFile(file);
        if (!detected) {
          errors.push(`${file.name}: filformatet stöds inte (PDF, Word, PowerPoint, Excel, text, CSV eller bild).`);
          continue;
        }
        if (file.size > MAX_FILE_BYTES) {
          errors.push(`${file.name} är större än 10 MB.`);
          continue;
        }
        const uid = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
        // Inklistrade skärmdumpar heter ofta bara "image.png" — ge dem ett läsbart namn.
        const name = file.name && file.name !== 'image.png' ? file.name : `Skärmdump ${next.length + 1}.png`;
        try {
          if (detected.kind === 'image') {
            const img = await prepareImage(file, detected.mime);
            next.push({ uid, name, mime: img.mime, kind: 'image', size: img.size, dataUrl: img.dataUrl });
          } else if (detected.kind === 'extract') {
            const result = await extractOnServer(file);
            if ('error' in result) {
              errors.push(result.error);
              continue;
            }
            next.push({
              uid,
              name,
              mime: result.mime,
              kind: 'text',
              size: file.size,
              text: result.text,
              truncated: result.truncated || undefined
            });
          } else {
            const text = await readAsText(file);
            if (!text.trim()) {
              errors.push(`${file.name} är tom.`);
              continue;
            }
            next.push({ uid, name, mime: detected.mime, kind: 'text', size: file.size, text });
          }
        } catch (err) {
          errors.push(err instanceof Error && err.message ? err.message : `${file.name}: kunde inte läsa filen.`);
          console.error('[DashboardChat] file read failed', err);
        }
      }
      if (errors.length > 0) setLocalError(errors.join(' '));
      if (next.length > 0) setAttachments((prev) => [...prev, ...next]);
    } finally {
      setIsProcessingFiles(false);
    }
  }

  function removeAttachment(uid: string) {
    setAttachments((prev) => prev.filter((a) => a.uid !== uid));
  }

  /**
   * Röstinmatning (§ 31): transkriptet läggs i rutan i stället för att skickas
   * automatiskt, så att människan läser igenom och skickar själv
   * (människa-i-loopen, EU AI Act art. 14). Flera inspelningar staplas på
   * varandra med mellanslag.
   */
  function appendTranscript(text: string) {
    const addition = text.trim();
    if (!addition) return;
    setInput((prev) => (prev.trim() ? `${prev.trim()} ${addition}` : addition));
    inputRef.current?.focus();
  }

  function submit() {
    const text = input.trim();
    if (!text && attachments.length === 0) return;
    // Bilder + vald modell utan vision → stoppa här med tydligt fel (servern
    // avvisar också, § 9.9 — aldrig tyst fallback).
    if (hasImageAttachment && selectedMeta && !selectedMeta.supportsVision) {
      const withVision = models.filter((m) => m.supportsVision).map((m) => m.label);
      setLocalError(
        `${selectedMeta.label} stödjer inte bilder. Välj ${[...withVision, 'Auto'].join(' eller ')}.`
      );
      return;
    }
    // Medan en turn körs blockerar vi INTE — ChattWorkspace köar meddelandet
    // och kör det när den pågående turen är klar (löpande feedback). Bilagor
    // hör till just det köade meddelandet.
    if (isProcessingFiles) return;
    setLocalError(null);
    // Användaren skickade aktivt → hoppa till botten så det egna meddelandet syns.
    setStickToBottom(true);
    const sentAttachments: ChatAttachment[] = attachments.map((a) => ({
      name: a.name,
      mime: a.mime,
      kind: a.kind,
      size: a.size,
      text: a.text,
      dataUrl: a.dataUrl,
      truncated: a.truncated
    }));
    setInput('');
    setAttachments([]);
    if (fileInputRef.current) fileInputRef.current.value = '';
    if (imageInputRef.current) imageInputRef.current.value = '';
    onSubmit(text, { attachments: sentAttachments });
  }

  function handleKey(e: React.KeyboardEvent<HTMLTextAreaElement>) {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      submit();
    }
  }

  // Går att skicka även medan en turn körs (meddelandet köas då). Vi blockerar
  // bara medan en bilaga fortfarande läses in.
  const canSubmit =
    !isProcessingFiles && (input.trim().length > 0 || attachments.length > 0);
  // Om en turn redan kör (eller det finns kö) hamnar nästa meddelande i kön.
  const willQueue = isPending || queued.length > 0;

  const inputPill = (
    <div
      onDragOver={(e) => {
        if (!e.dataTransfer.types.includes('Files')) return;
        e.preventDefault();
        setIsDraggingFiles(true);
      }}
      onDragLeave={(e) => {
        if (e.currentTarget.contains(e.relatedTarget as Node | null)) return;
        setIsDraggingFiles(false);
      }}
      onDrop={(e) => {
        if (e.dataTransfer.files.length === 0) return;
        e.preventDefault();
        setIsDraggingFiles(false);
        void addFiles(e.dataTransfer.files);
      }}
      className={`rounded-[22px] border bg-surface px-5 pb-3 pt-4 shadow-xl shadow-movexum-svart/[0.06] transition focus-within:border-strong focus-within:shadow-movexum-svart/10 focus-within:ring-4 focus-within:ring-movexum-pastell-lila/40 dark:focus-within:ring-movexum-morklila/40 ${
        isDraggingFiles ? 'border-brand ring-2 ring-movexum-pastell-lila dark:ring-movexum-morklila' : 'border-default'
      }`}
    >
      {isDraggingFiles && (
        <p className="mb-2 text-[12px] font-medium text-foreground-muted">Släpp filerna för att bifoga dem</p>
      )}
      {attachments.length > 0 && (
        <ul className="mb-2 flex flex-wrap gap-2">
          {attachments.map((a) => (
            <li
              key={a.uid}
              className="group inline-flex items-center gap-2 rounded-xl border border-default bg-canvas-subtle py-1 pl-1.5 pr-2 text-[12px] text-foreground"
            >
              {a.kind === 'image' && a.dataUrl ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img src={a.dataUrl} alt="" className="h-7 w-7 rounded-lg object-cover" />
              ) : (
                <span className="flex h-7 w-7 items-center justify-center rounded-lg bg-movexum-pastell-bla text-movexum-djupbla">
                  <Icon name="doc" size={13} />
                </span>
              )}
              <span className="max-w-[160px] truncate font-medium">{a.name}</span>
              <span className="text-foreground-subtle">{formatBytes(a.size)}</span>
              <button
                type="button"
                onClick={() => removeAttachment(a.uid)}
                className="flex h-5 w-5 items-center justify-center rounded-md text-foreground-subtle transition hover:bg-canvas-muted hover:text-foreground"
                aria-label={`Ta bort ${a.name}`}
              >
                <Icon name="x" size={11} />
              </button>
            </li>
          ))}
        </ul>
      )}

      <textarea
        ref={inputRef}
        value={input}
        onChange={(e) => setInput(e.target.value)}
        onKeyDown={handleKey}
        onPaste={(e) => {
          // Inklistrad skärmdump/fil → bifoga den (text klistras in som vanligt).
          const files = Array.from(e.clipboardData.files);
          if (files.length === 0) return;
          e.preventDefault();
          void addFiles(files);
        }}
        placeholder={
          willQueue
            ? 'Skriv ett meddelande — det köas och körs när det pågående svaret är klart…'
            : activeAgent
              ? `Fråga ${activeAgent.name}…`
              : `Fråga ${assistantName} om portföljen, ett bolag eller en aktivitet…`
        }
        rows={1}
        className="block w-full resize-none bg-transparent text-[15px] leading-6 text-foreground placeholder:text-foreground-subtle focus:outline-none disabled:opacity-50"
      />
      {showTips && promptGuide ? (
        <PromptTips
          id="chat-prompt-tips"
          guide={promptGuide}
          interviewAdded={hasInterviewRequest(input)}
          onAddInterview={() => {
            // Del 4: be agenten intervjua dig. Raden läggs sist i rutan —
            // skickas inte.
            setInput((prev) => withInterviewRequest(prev));
            inputRef.current?.focus();
          }}
        />
      ) : null}

      <input
        ref={fileInputRef}
        type="file"
        multiple
        accept={ACCEPT_FILE_ATTR}
        className="hidden"
        onChange={(e) => {
          if (e.target.files && e.target.files.length > 0) addFiles(e.target.files);
        }}
      />

      <input
        ref={imageInputRef}
        type="file"
        multiple
        accept={ACCEPT_IMAGE_ATTR}
        className="hidden"
        onChange={(e) => {
          const target = e.target;
          const files = target.files;
          if (files && files.length > 0) {
            void addFiles(files).finally(() => {
              target.value = '';
            });
          } else {
            target.value = '';
          }
        }}
      />

      {shownError && (
        <div className="mt-2 rounded-xl bg-movexum-pastell-orange px-3 py-2 text-[12.5px] text-movexum-morkorange">
          {shownError}
        </div>
      )}

      <div className="mt-3 flex items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-1.5">
          <VoiceInputButton
            disabled={isProcessingFiles}
            onError={(message) => setLocalError(message || null)}
            onTranscript={appendTranscript}
          />
          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            disabled={isProcessingFiles || attachments.length >= MAX_ATTACHMENTS}
            className={ICON_BTN}
            title={`Bifoga fil (PDF, Word, PowerPoint, Excel, text, CSV eller bild · max ${MAX_ATTACHMENTS} filer · 10 MB/fil). Du kan också dra in filer eller klistra in en skärmdump.`}
            aria-label="Bifoga fil"
          >
            <Icon name="paperclip" size={14} />
          </button>
          {isProcessingFiles && (
            <span className="text-[11.5px] text-foreground-subtle">Läser fil…</span>
          )}
          <button
            type="button"
            onClick={() => imageInputRef.current?.click()}
            disabled={attachments.length >= MAX_ATTACHMENTS}
            className={ICON_BTN}
            title={`Bifoga bild (JPG, PNG, WebP, HEIC m.fl. · max ${MAX_ATTACHMENTS} bilagor · 10 MB/fil)`}
            aria-label="Bifoga bild"
          >
            <Icon name="image" size={14} />
          </button>
          {/* Webbsökningen är alltid på (§ 9.8) — ingen knapp och ingen rad i
              rutan. Steget "Söker på internet" och källorna i svaret visar
              när en sökning gjorts. */}
          <ModelPicker
            models={models}
            value={selectedModel}
            hasImages={hasImageAttachment}
            onChange={(id) => onModelChange?.(id)}
          />
          {onOpenMeeting && (
            <button
              type="button"
              onClick={onOpenMeeting}
              className={`${CHIP_BASE} ${CHIP_OFF}`}
              title="Mötesläge: spela in ett möte, få allt transkriberat live och spara protokollet på ett bolagskort"
            >
              <Icon name="mic" size={12} />
              Möte
            </button>
          )}
          {!isActive && agents.length > 0 && (
            <button
              type="button"
              role="switch"
              aria-checked={showAssistants}
              onClick={() => setShowAssistants((v) => !v)}
              className={`${CHIP_BASE} ${showAssistants ? CHIP_ON : CHIP_OFF}`}
              title="Visa assistenter — fördefinierade AI-agenter du kan starta en chatt med"
            >
              <Icon name="bot" size={12} />
              Assistenter
            </button>
          )}
          {promptGuide && (
            <button
              type="button"
              aria-expanded={showTips}
              aria-controls="chat-prompt-tips"
              onClick={() => setTipsOpen(!showTips)}
              className={`${CHIP_BASE} ${showTips ? CHIP_ON : CHIP_OFF}`}
              title="Vad din fråga bör innehålla — för den här mallen"
            >
              <Icon name="pencil" size={12} />
              Skrivtips
            </button>
          )}
          <button
            type="button"
            onClick={() => setShowGuide(true)}
            className={`${CHIP_BASE} ${CHIP_OFF}`}
            title="Vad kan chatten göra? Öppna guiden med exempel för din roll"
          >
            <Icon name="help" size={12} />
            Hjälp
          </button>
        </div>
        <button
          type="button"
          onClick={submit}
          disabled={!canSubmit}
          aria-label={willQueue ? 'Köa meddelande' : 'Skicka'}
          title={willQueue ? 'Köa meddelande (körs när pågående svar är klart)' : 'Skicka'}
          className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-foreground text-foreground-inverse shadow-sm shadow-movexum-svart/20 transition hover:opacity-85 disabled:cursor-not-allowed disabled:bg-foreground-subtle disabled:opacity-50 disabled:shadow-none"
        >
          <Icon name={willQueue ? 'plus' : 'arrow'} size={16} />
        </button>
      </div>
    </div>
  );

  // Dokument i chatten (§ 64): kortet öppnar dokumentet i panelen bredvid
  // chatten, där det läses och redigeras direkt. Nedladdning finns kvar som
  // ett eget val. Äldre dokument (utan sparad struktur) öppnas inte — de
  // laddas ned som förut.
  function renderGeneratedFiles(files?: GeneratedFileRef[]) {
    if (!files || files.length === 0) return null;
    return (
      <ul className="mt-3 flex flex-wrap gap-3">
        {files.map((f0) => {
          const f = fileOverrides?.[f0.user_file_id] ?? f0;
          const canOpen = !!onOpenFile && !!f.editable;
          const isOpen = openFileId === f.user_file_id;
          const activate = () => (canOpen ? onOpenFile!(f) : onDownload(f));
          const exportFormats = f.editable && isExportFormat(f.doc_kind) ? exportFormatsFor(f.doc_kind) : [];
          return (
            <li key={f.user_file_id}>
              <div
                className={`w-[300px] max-w-full overflow-hidden rounded-2xl border bg-surface shadow-lg shadow-movexum-svart/5 transition hover:border-strong ${
                  isOpen ? 'border-strong ring-2 ring-movexum-pastell-lila dark:ring-movexum-morklila' : 'border-default'
                }`}
              >
                {f.cover || f.preview_svg ? (
                  <button
                    type="button"
                    onClick={activate}
                    className="block w-full bg-canvas-subtle text-left"
                    title={canOpen ? `Öppna ${f.title || f.filename} här i chatten` : `Ladda ned ${f.filename}`}
                    aria-label={canOpen ? `Öppna ${f.title || f.filename}` : `Ladda ned ${f.filename}`}
                  >
                    {f.cover ? (
                      // Presentationens omslag som det ser ut i filen (foto, logotyp, titel).
                      <DeckCoverCard file={f} />
                    ) : (
                      <BrandSvgImage
                        svg={f.preview_svg!}
                        alt={`Förhandsgranskning av ${f.filename}`}
                        className="block w-full"
                      />
                    )}
                  </button>
                ) : null}
                <div className="flex items-center gap-2 px-3 py-2">
                  <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-movexum-pastell-lila text-movexum-morklila">
                    <Icon name={DOC_ICON[f.doc_kind] || 'doc'} size={14} />
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-[12.5px] font-medium text-foreground" title={f.title || f.filename}>
                      {f.title || f.filename}
                    </span>
                    <span className="block truncate text-[11px] uppercase tracking-wide text-foreground-subtle">
                      {f.doc_kind}
                      {f.rev && f.rev > 1 ? ` · v${f.rev}` : ''} · {Math.max(1, Math.round((f.size_bytes || 0) / 1024))} kB
                    </span>
                  </span>
                  {canOpen ? (
                    <>
                      <button
                        type="button"
                        onClick={() => onOpenFile!(f)}
                        className="inline-flex shrink-0 items-center gap-1.5 rounded-lg bg-brand px-2.5 py-1.5 text-[12px] font-medium text-brand-foreground transition hover:bg-brand-hover"
                        title="Öppna och redigera här i chatten"
                      >
                        <Icon name={isOpen ? 'eye' : 'pencil'} size={13} />
                        {isOpen ? 'Öppet' : 'Öppna'}
                      </button>
                      <button
                        type="button"
                        onClick={() => onDownload(f)}
                        className="inline-flex h-[30px] w-[30px] shrink-0 items-center justify-center rounded-lg border border-default bg-canvas-subtle text-foreground-muted transition hover:border-strong hover:text-foreground"
                        title={`Ladda ned ${f.filename}`}
                        aria-label={`Ladda ned ${f.filename}`}
                      >
                        <Icon name="download" size={13} />
                      </button>
                    </>
                  ) : (
                    <button
                      type="button"
                      onClick={() => onDownload(f)}
                      className="inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-default bg-canvas-subtle px-2.5 py-1.5 text-[12px] font-medium text-foreground transition hover:border-strong hover:bg-canvas-muted"
                      title={`Ladda ned ${f.filename}`}
                    >
                      <Icon name="download" size={13} />
                      Ladda ned
                    </button>
                  )}
                </div>
                {exportFormats.length > 1 ? (
                  // Export (§ 66): samma dokument i ett annat format, byggt ur senaste sparade versionen.
                  <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1 border-t border-default px-3 py-1.5 text-[11.5px] text-foreground-subtle">
                    <span>Ladda ned som</span>
                    {exportFormats.map((format) => (
                      <a
                        key={format}
                        href={
                          format === f.doc_kind
                            ? `/api/files/${f.user_file_id}`
                            : `/api/files/${f.user_file_id}/export?format=${format}`
                        }
                        className="font-medium text-foreground-muted underline decoration-transparent underline-offset-2 transition hover:text-foreground hover:decoration-current"
                      >
                        {EXPORT_FORMAT_NAME[format]}
                      </a>
                    ))}
                  </div>
                ) : null}
              </div>
            </li>
          );
        })}
      </ul>
    );
  }

  // Webbkällor (§ 9.8): numrerade källor under svaret. Numret är detsamma
  // som står i hakparentes i texten och gäller i hela tråden. Källor som
  // svaret hänvisar till visas direkt; övriga som lästes i turen ligger
  // bakom en utfällning. Bara http(s)-URL:er sparas (dedupeReferences).
  function sourceChip({ n, source }: SourceView) {
    return (
      <li key={`${n}-${source.url}`}>
        <a
          href={source.url}
          target="_blank"
          rel="noopener noreferrer"
          className="inline-flex max-w-[300px] items-center gap-1.5 rounded-full border border-default bg-canvas-subtle py-1 pl-1 pr-2.5 text-[12px] text-foreground transition hover:border-strong hover:bg-canvas-muted"
          title={source.url}
        >
          <span className="inline-flex h-[18px] min-w-[18px] shrink-0 items-center justify-center rounded-full bg-canvas-muted px-1 text-[10.5px] font-semibold tabular-nums text-foreground-muted">
            {n}
          </span>
          <span className="truncate">{source.title}</span>
          {source.source && (
            <span className="shrink-0 text-foreground-subtle">· {source.source}</span>
          )}
        </a>
      </li>
    );
  }

  function renderSources(text: string, sources?: WebSearchSourceRef[]) {
    const { cited, other } = splitSourcesForDisplay(text, sources);
    if (cited.length === 0) return null;
    return (
      <div className="mt-3 max-w-[640px]">
        <p className="mb-1.5 flex items-center gap-1.5 text-[11px] font-medium uppercase tracking-wide text-foreground-subtle">
          <Icon name="globe" size={11} />
          Källor från webben
        </p>
        <ul className="flex flex-wrap gap-2">{cited.map(sourceChip)}</ul>
        {other.length > 0 && (
          <details className="mt-2">
            <summary className="cursor-pointer text-[12px] text-foreground-subtle hover:text-foreground">
              {other.length === 1
                ? '1 källa till lästes i sökningen'
                : `${other.length} källor till lästes i sökningen`}
            </summary>
            <ul className="mt-2 flex flex-wrap gap-2">{other.map(sourceChip)}</ul>
          </details>
        )}
      </div>
    );
  }

  // Systemkvitto (§ 33.4): "Utfört i systemet" — byggt server-side ur
  // verktygsresultaten, ALDRIG ur modellens text. Det är detta blocket
  // användaren ska lita på; säger texten något annat är det texten som har
  // fel. Misslyckade skrivningar visas i Movexum-orange (ingen röd, § 2.3).
  /**
   * Raden under ett svar: bara modellen som svarade (transparens art. 13) —
   * som Claude och ChatGPT. Inga token- eller miljösiffror i chatten; de
   * redovisas per period under Inställningar → AI-analys (§ 28.2).
   */
  function renderTurnUsage(msg: UiMessage) {
    const label = msg.model ? modelLabel(msg.model, models) : null;
    // Tumme upp/ned (§ 9.10): bara på svar som finns sparade i tråden.
    const messageAt = msg.at;
    if (onFeedback && messageAt) {
      return (
        <MessageFeedback
          key={messageAt}
          state={feedback?.[messageAt]}
          onRate={(rating, reason) => onFeedback(messageAt, rating, reason)}
          trailing={label ? <span className="text-[11px] text-foreground-subtle">{label}</span> : null}
        />
      );
    }
    if (!label) return null;
    return <p className="mt-1.5 text-[11px] text-foreground-subtle">{label}</p>;
  }

  function renderActions(actions?: AgentActionReceipt[]) {
    if (!actions || actions.length === 0) return null;
    const total = actions.length;
    const failed = actions.filter((a) => !a.ok).length;
    const partial = actions.filter((a) => a.ok && a.warning).length;
    const succeeded = total - failed;
    const allGood = failed === 0 && partial === 0;
    return (
      <div
        className={
          'mt-3 max-w-[640px] rounded-2xl border p-3.5 ' +
          (failed > 0
            ? 'border-movexum-orange/60 bg-movexum-pastell-orange/40 dark:bg-movexum-morkorange/20'
            : partial > 0
              ? 'border-movexum-gul/60 bg-movexum-pastell-gul/50 dark:bg-movexum-morkgul/20'
              : 'border-default bg-canvas-subtle')
        }
        role="status"
      >
        <p className="flex items-center gap-1.5 text-[10.5px] font-semibold uppercase tracking-[0.06em] text-foreground-subtle">
          <Icon name={allGood ? 'check' : 'alert'} size={11} />
          Utfört i systemet · {succeeded} av {total} {total === 1 ? 'skrivning' : 'skrivningar'} sparade
          {failed > 0 ? ` · ${failed} misslyckades` : ''}
        </p>
        <ul className="mt-2 flex flex-col gap-1.5">
          {actions.map((a, i) => (
            <li key={i} className="flex items-start gap-2 text-[12.5px] leading-snug">
              <span
                className={
                  'mt-0.5 shrink-0 ' +
                  (a.ok
                    ? 'text-movexum-morkgron dark:text-movexum-ljusgron'
                    : 'text-movexum-morkorange dark:text-movexum-orange')
                }
                aria-label={a.ok ? 'Sparat' : 'Inte sparat'}
              >
                <Icon name={a.ok ? 'check' : 'x'} size={12} />
              </span>
              <span className="min-w-0 flex-1">
                <span className="text-foreground">{a.label}</span>
                {a.summary ? <span className="text-foreground-muted"> — {a.summary}</span> : null}
                {!a.ok ? (
                  <span className="block text-movexum-morkorange dark:text-movexum-orange">
                    Inte sparat: {a.error ?? 'okänt fel'}
                  </span>
                ) : null}
                {a.ok && a.warning ? (
                  <span className="block text-movexum-morkgul dark:text-movexum-gul">{a.warning}</span>
                ) : null}
              </span>
              {a.ok && a.href ? (
                (() => {
                  // Utskick och enkäter öppnas bredvid chatten (§ 65); allt
                  // annat leder till sin sida som förut.
                  const item = onOpenWorkItem ? chatWorkItemFromHref(a.href) : null;
                  const chip =
                    'inline-flex shrink-0 items-center gap-1 rounded-full border border-default bg-surface px-2 py-0.5 text-[11.5px] text-link hover:border-strong';
                  if (!item) {
                    return (
                      <a href={a.href} className={chip} title="Öppna och kontrollera">
                        Öppna
                        <Icon name="arrow" size={10} />
                      </a>
                    );
                  }
                  const isOpen = openWorkItem?.kind === item.kind && openWorkItem.id === item.id;
                  return (
                    <button
                      type="button"
                      className={chip + (isOpen ? ' border-strong text-foreground' : '')}
                      onClick={() => onOpenWorkItem!(item)}
                      title="Visa och redigera bredvid chatten"
                      aria-pressed={isOpen}
                    >
                      {isOpen ? 'Öppet' : 'Öppna'}
                      <Icon name="arrow" size={10} />
                    </button>
                  );
                })()
              ) : null}
            </li>
          ))}
        </ul>
        {failed > 0 ? (
          <p className="mt-2 text-[11.5px] text-foreground-muted">
            Det som är markerat som inte sparat finns inte i systemet, oavsett vad svaret ovan säger. Be
            chatten försöka igen med rättade uppgifter, eller lägg in det manuellt.
          </p>
        ) : null}
      </div>
    );
  }

  // Godkännandekort (§ 33): visas bara på det SENASTE assistant-svaret och
  // bara medan inget nytt körs/köas — ett klick skickar "Godkänn"/"Avbryt"
  // som en vanlig user-tur, varpå kortet försvinner (meddelandet är inte
  // längre senast). Knappen är UX, inte säkerhetsgränsen (RBAC/skrivlagret).
  function renderApprovalRequest(msg: UiMessage, isLast: boolean) {
    if (!msg.approval_request || !isLast || !onApproval) return null;
    if (isPending || queued.length > 0) return null;
    return (
      <div className="mt-3 max-w-[640px] rounded-2xl border border-default bg-canvas-subtle p-3.5">
        <p className="flex items-center gap-1.5 text-[10.5px] font-semibold uppercase tracking-[0.06em] text-foreground-subtle">
          <Icon name="check" size={11} />
          Väntar på ditt godkännande
        </p>
        <p className="mt-1.5 text-[13.5px] leading-relaxed text-foreground">
          {msg.approval_request.summary}
        </p>
        <div className="mt-3 flex items-center gap-2">
          <button
            type="button"
            onClick={() => onApproval(true)}
            className="inline-flex items-center gap-1.5 rounded-xl bg-brand px-4 py-2 text-[13px] font-medium text-brand-foreground transition hover:bg-brand-hover"
          >
            <Icon name="check" size={13} />
            Godkänn
          </button>
          <button
            type="button"
            onClick={() => onApproval(false)}
            className="inline-flex items-center gap-1.5 rounded-xl border border-default px-4 py-2 text-[13px] font-medium text-foreground-muted transition hover:border-strong hover:text-foreground"
          >
            <Icon name="x" size={12} />
            Avbryt
          </button>
        </div>
      </div>
    );
  }

  // Möteskort (§ 34): agenten har förberett mötesläget via `start_meeting`.
  // Visas som "Starta mötet"-knapp på det senaste assistant-svaret — själva
  // starten (och samtyckesgrinden) är alltid ett mänskligt klick i panelen.
  function renderMeetingRequest(msg: UiMessage, isLast: boolean) {
    if (!msg.meeting_request || !isLast || !onStartMeeting) return null;
    if (isPending || queued.length > 0) return null;
    const req = msg.meeting_request;
    return (
      <div className="mt-3 max-w-[640px] rounded-2xl border border-default bg-canvas-subtle p-3.5">
        <p className="flex items-center gap-1.5 text-[10.5px] font-semibold uppercase tracking-[0.06em] text-foreground-subtle">
          <Icon name="mic" size={11} />
          Mötesläge förberett
        </p>
        <p className="mt-1.5 text-[13.5px] leading-relaxed text-foreground">
          {req.kind && req.kind !== 'startup'
            ? `${req.kind === 'internal' ? 'Internt möte' : 'Externt möte'}${
                req.counterpart ? ` med ${req.counterpart}` : ''
              }${req.title ? ` — ${req.title}` : ''}. Allt som sägs transkriberas live och kan sparas som fil i dina Filer efter granskning.`
            : `${
                req.startup_name
                  ? `Möte med ${req.startup_name}${req.title ? ` — ${req.title}` : ''}. `
                  : req.title
                    ? `${req.title}. `
                    : ''
              }Allt som sägs transkriberas live och kan sparas på bolagskortet efter granskning.`}
        </p>
        <div className="mt-3 flex items-center gap-2">
          <button
            type="button"
            onClick={() => onStartMeeting(req)}
            className="inline-flex items-center gap-1.5 rounded-xl bg-brand px-4 py-2 text-[13px] font-medium text-brand-foreground transition hover:bg-brand-hover"
          >
            <Icon name="mic" size={13} />
            Starta mötet
          </button>
        </div>
      </div>
    );
  }

  function visualDownload(v: InlineVisualRef, format: 'png' | 'jpeg') {
    void downloadVisualImage(v, format).catch(() => {
      setLocalError('Kunde inte ladda ned bilden — försök igen.');
    });
  }

  function visualDownloadButtons(v: InlineVisualRef, size: 'sm' | 'lg' = 'sm') {
    const cls =
      size === 'lg'
        ? 'inline-flex items-center gap-1.5 rounded-lg border border-default bg-canvas-subtle px-3 py-1.5 text-[12.5px] font-medium text-foreground transition hover:border-strong hover:bg-canvas-muted'
        : 'inline-flex items-center gap-1 rounded-lg border border-default bg-canvas-subtle px-2 py-1 text-[11.5px] font-medium text-foreground transition hover:border-strong hover:bg-canvas-muted';
    return (
      <>
        <button
          type="button"
          onClick={() => visualDownload(v, 'png')}
          className={cls}
          title="Ladda ned som PNG-bild"
        >
          <Icon name="download" size={size === 'lg' ? 13 : 12} />
          PNG
        </button>
        <button
          type="button"
          onClick={() => visualDownload(v, 'jpeg')}
          className={cls}
          title="Ladda ned som JPEG-bild"
        >
          <Icon name="download" size={size === 'lg' ? 13 : 12} />
          JPEG
        </button>
      </>
    );
  }

  // Inline-visualiseringar — visas i chattens fulla bredd; klick öppnar
  // fullskärmsvyn, och PNG/JPEG laddas ned direkt från kortet.
  function renderVisuals(visuals?: InlineVisualRef[]) {
    if (!visuals || visuals.length === 0) return null;
    return (
      <div className="mt-3 flex w-full flex-col gap-4">
        {visuals.map((v) => (
          <figure
            key={v.id}
            className="w-full overflow-hidden rounded-2xl border border-default bg-surface shadow-lg shadow-movexum-svart/5"
          >
            <figcaption className="flex items-center justify-between gap-2 border-b border-default px-4 py-2.5">
              <span className="inline-flex min-w-0 items-center gap-2">
                <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md bg-movexum-pastell-bla text-movexum-djupbla">
                  <Icon name="graph" size={13} />
                </span>
                <span className="truncate font-heading text-[13px] font-semibold text-foreground">
                  {v.title || (v.kind === 'stats' ? 'Nyckeltal' : 'Diagram')}
                </span>
              </span>
              <span className="flex shrink-0 items-center gap-1.5">
                {visualDownloadButtons(v)}
                <button
                  type="button"
                  onClick={() => setLightbox(v)}
                  className="inline-flex h-7 w-7 items-center justify-center rounded-lg text-foreground-subtle transition hover:bg-canvas-muted hover:text-foreground"
                  title="Visa i fullskärm"
                  aria-label="Visa i fullskärm"
                >
                  <Icon name="external" size={13} />
                </button>
              </span>
            </figcaption>
            <button
              type="button"
              onClick={() => setLightbox(v)}
              className="block w-full cursor-zoom-in bg-movexum-vit"
              title="Klicka för fullskärm"
            >
              <BrandSvgImage
                svg={v.svg}
                alt={v.title || 'Visualisering'}
                className="block w-full"
                width={v.width}
                height={v.height}
              />
            </button>
          </figure>
        ))}
      </div>
    );
  }

  return (
    <div className={`flex min-h-0 flex-1 flex-col ${className}`}>
      {showGuide && (
        <ChatHelpGuide
          roles={userRoles}
          onClose={() => setShowGuide(false)}
          onUseExample={(text) => {
            // Exemplet läggs i chattrutan men skickas INTE — användaren
            // läser, justerar och skickar själv (människa-i-loopen).
            setInput(text);
            setShowGuide(false);
            inputRef.current?.focus();
          }}
        />
      )}
      {lightbox && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-movexum-svart/70 p-4 backdrop-blur-sm md:p-8"
          role="dialog"
          aria-modal="true"
          aria-label={lightbox.title || 'Visualisering i fullskärm'}
          onClick={() => setLightbox(null)}
        >
          <div
            className="flex max-h-full w-full max-w-[1320px] flex-col overflow-hidden rounded-2xl border border-default bg-surface shadow-xl shadow-movexum-svart/20"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between gap-3 border-b border-default px-4 py-3">
              <span className="truncate font-heading text-[15px] font-semibold text-foreground">
                {lightbox.title || (lightbox.kind === 'stats' ? 'Nyckeltal' : 'Diagram')}
              </span>
              <span className="flex shrink-0 items-center gap-2">
                {visualDownloadButtons(lightbox, 'lg')}
                <button
                  type="button"
                  onClick={() => setLightbox(null)}
                  className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-foreground-subtle transition hover:bg-canvas-muted hover:text-foreground"
                  title="Stäng"
                  aria-label="Stäng fullskärmsvyn"
                >
                  <Icon name="x" size={15} />
                </button>
              </span>
            </div>
            <div className="min-h-0 flex-1 overflow-auto bg-movexum-vit">
              <BrandSvgImage
                svg={lightbox.svg}
                alt={lightbox.title || 'Visualisering'}
                className="block w-full"
                width={lightbox.width}
                height={lightbox.height}
              />
            </div>
          </div>
        </div>
      )}
      {!isActive ? (
        <div className="flex min-h-0 flex-1 items-start justify-center overflow-y-auto py-10">
          <div className="mx-auto my-auto flex w-full max-w-[760px] flex-col px-6">
            <AssistantNameChip name={assistantName} onRenamed={setAssistantName} />
            {greeting && (
              <h1 className="mt-5 font-heading text-[32px] font-bold leading-[1.05] tracking-[-0.02em] text-foreground md:text-[46px]">
                {greeting}
              </h1>
            )}
            <p className="mt-3 text-[15px] text-foreground-subtle md:text-[16px]">
              {assistantName} här. Vad kan jag hjälpa dig med idag?
            </p>
            <button
              type="button"
              onClick={() => setShowGuide(true)}
              className="mt-2 inline-flex items-center gap-1.5 self-start text-[13px] text-foreground-muted transition hover:text-foreground"
            >
              <Icon name="help" size={13} />
              Vad kan chatten göra? Se guiden med exempel
            </button>

            {activeAgent && (
              <div className="mt-5 flex items-center gap-2">
                <span className="inline-flex items-center gap-2 rounded-full bg-canvas-subtle px-3 py-1 text-[12px] text-foreground-muted">
                  <span className={`flex h-4 w-4 items-center justify-center rounded-full ${toneFor(activeAgent.id).swatch}`}>
                    <Icon name="sparkle" size={9} />
                  </span>
                  Med {activeAgent.name}
                  <button
                    type="button"
                    onClick={() => onPickAgent(null)}
                    className="text-foreground-subtle transition hover:text-foreground"
                    aria-label="Avsluta agentläge"
                  >
                    <Icon name="x" size={11} />
                  </button>
                </span>
              </div>
            )}

            <div className="mt-6">{inputPill}</div>

            {connectors.length > 0 && (
              <section className="mt-12">
                <div className="mb-3 flex items-baseline justify-between">
                  <h2 className="font-heading text-[13px] font-semibold uppercase tracking-[0.08em] text-foreground-subtle">
                    Mina connectors
                  </h2>
                  <a href="/integrationer" className="text-[12px] text-foreground-subtle transition hover:text-foreground">
                    Hantera
                  </a>
                </div>
                <div className="grid grid-cols-2 gap-2 md:grid-cols-3 lg:grid-cols-6">
                  {connectors.slice(0, 6).map((c) => {
                    const tone = toneFor(`${c.kind}:${c.id}`);
                    return (
                      <a
                        key={`${c.kind}-${c.id}`}
                        href={`/integrationer/connectors/${c.kind}/${encodeURIComponent(c.id)}`}
                        className="group flex flex-col items-start gap-2 rounded-2xl border border-default bg-surface p-3 transition hover:-translate-y-0.5 hover:border-strong hover:shadow-sm hover:shadow-movexum-svart/10"
                        title={c.blurb || c.name}
                      >
                        <span className={`flex h-7 w-7 items-center justify-center rounded-lg ${tone.swatch}`}>
                          <Icon name="sparkle" size={12} />
                        </span>
                        <span className="line-clamp-2 font-heading text-[12.5px] font-semibold leading-tight text-foreground">
                          {c.name}
                        </span>
                      </a>
                    );
                  })}
                </div>
              </section>
            )}

            {showAssistants && agents.length > 0 ? (
              <section className="mt-12">
                <div className="mb-3 flex items-baseline justify-between">
                  <h2 className="font-heading text-[13px] font-semibold uppercase tracking-[0.08em] text-foreground-subtle">
                    Assistenter
                  </h2>
                  <a href="/toolbox" className="text-[12px] text-foreground-subtle transition hover:text-foreground">
                    Alla
                  </a>
                </div>
                <div className="grid grid-cols-1 gap-3 md:grid-cols-2 lg:grid-cols-3">
                  {agents.map((a) => {
                    const tone = toneFor(a.id);
                    const selected = activeAgent?.id === a.id;
                    return (
                      <button
                        key={a.id}
                        type="button"
                        onClick={() => onPickAgent(a)}
                        className={`group flex flex-col gap-2 rounded-2xl border bg-surface p-4 text-left transition hover:-translate-y-0.5 hover:border-strong hover:shadow-sm hover:shadow-movexum-svart/10 ${
                          selected ? 'border-strong shadow-sm shadow-movexum-svart/10' : 'border-default'
                        }`}
                      >
                        <span className={`flex h-8 w-8 items-center justify-center rounded-xl ${tone.swatch}`}>
                          <Icon name="sparkle" size={14} />
                        </span>
                        <span className="font-heading text-[14.5px] font-semibold leading-tight text-foreground">
                          {a.name}
                        </span>
                        {a.description ? (
                          <span className="line-clamp-2 text-[12.5px] leading-snug text-foreground-muted">
                            {a.description}
                          </span>
                        ) : null}
                        <span className="mt-auto pt-1 text-[11px] text-foreground-subtle">
                          {a.runs ? `${a.runs} körningar` : 'Klicka för att starta'}
                        </span>
                      </button>
                    );
                  })}
                </div>
              </section>
            ) : (
              <section className="mt-12">
                <div className="mb-3 flex items-baseline justify-between">
                  <div>
                    <h2 className="font-heading text-[13px] font-semibold uppercase tracking-[0.08em] text-foreground-subtle">
                      Aktivitet
                    </h2>
                    <p className="mt-0.5 text-[12px] text-foreground-subtle">
                      Det du gjort och det som rör dig i systemet
                    </p>
                  </div>
                  <a href="/aktivitet" className="text-[12px] text-foreground-subtle transition hover:text-foreground">
                    Alla
                  </a>
                </div>
                {activities.length === 0 ? (
                  <div className="rounded-2xl border border-default bg-surface px-4 py-8 text-center text-[13px] text-foreground-subtle">
                    Inget än. Det du gör i systemet — och det du bjuds in till — dyker upp här.
                  </div>
                ) : (
                  <>
                    <ul className="overflow-hidden rounded-2xl border border-default bg-surface">
                      {activities.slice(0, visibleActivities).map((act, i) => {
                        const v = activityVisual(act);
                        const href =
                          act.href ?? (act.startupId ? `/startups/${act.startupId}` : undefined);
                        const inner = (
                          <>
                            <span className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-lg ${v.swatch}`}>
                              {act.toolIcon ? (
                                <span className="text-[13px] leading-none">{act.toolIcon}</span>
                              ) : (
                                <Icon name={v.icon} size={13} />
                              )}
                            </span>
                            <div className="flex min-w-0 flex-1 items-center gap-2">
                              <p className="truncate text-[13px] font-medium text-foreground">{act.title}</p>
                              {act.startupName && (
                                <span className="shrink-0 truncate text-[12px] text-foreground-muted">
                                  {act.startupName}
                                </span>
                              )}
                              {act.viaAgent && (
                                <span
                                  className="inline-flex shrink-0 items-center gap-1 rounded-md bg-canvas-muted px-1.5 py-0.5 text-[10px] font-medium text-foreground-subtle"
                                  title="Utfört via AI-chatten"
                                >
                                  <Icon name="sparkle" size={9} />
                                  AI
                                </span>
                              )}
                            </div>
                            <span className="shrink-0 text-[11.5px] text-foreground-subtle">
                              {clockNow === null ? '' : relativeTime(act.created, clockNow)}
                            </span>
                            {href && (
                              <Icon
                                name="arrow-up-right"
                                size={13}
                                className="shrink-0 text-foreground-subtle transition group-hover:text-foreground"
                              />
                            )}
                          </>
                        );
                        const rowClass = `group flex items-center gap-2.5 px-4 py-2 transition ${
                          i > 0 ? 'border-t border-default' : ''
                        } ${href ? 'hover:bg-canvas-subtle' : ''}`;
                        const rowTitle = act.actorName ? `Av ${act.actorName}` : undefined;
                        return (
                          <li key={act.id}>
                            {href ? (
                              <a href={href} className={rowClass} title={rowTitle}>
                                {inner}
                              </a>
                            ) : (
                              <div className={rowClass} title={rowTitle}>
                                {inner}
                              </div>
                            )}
                          </li>
                        );
                      })}
                    </ul>
                    {activities.length > 5 && (
                      <div className="mt-2 flex items-center justify-center gap-2">
                        {visibleActivities < activities.length && (
                          <button
                            type="button"
                            onClick={() =>
                              setVisibleActivities((v) =>
                                Math.min(activities.length, v + ACTIVITY_STEP)
                              )
                            }
                            className="flex items-center justify-center gap-1.5 rounded-xl px-4 py-2 text-[12px] text-foreground-subtle transition hover:bg-canvas-subtle hover:text-foreground"
                          >
                            {`Visa ${Math.min(activities.length - visibleActivities, ACTIVITY_STEP)} till`}
                            <Icon name="chevdown" size={13} />
                          </button>
                        )}
                        {visibleActivities > 5 && (
                          <button
                            type="button"
                            onClick={() => setVisibleActivities(5)}
                            className="flex items-center justify-center gap-1.5 rounded-xl px-4 py-2 text-[12px] text-foreground-subtle transition hover:bg-canvas-subtle hover:text-foreground"
                          >
                            Visa färre
                            <Icon name="chevdown" size={13} className="rotate-180" />
                          </button>
                        )}
                      </div>
                    )}
                  </>
                )}
              </section>
            )}

            <p className="mt-10 text-center text-[11px] text-foreground-subtle">
              AI-verktyg drivs av Mistral / Le Chat (Frankrike, EU-suveränt). Konfidentiella anteckningar exkluderas alltid.
            </p>
          </div>
        </div>
      ) : (
        <div className="flex min-h-0 flex-1 flex-col">
          <div className="relative min-h-0 flex-1">
            <div ref={scrollRef} onScroll={onScroll} className="absolute inset-0 overflow-y-auto">
            <div className="mx-auto flex w-full max-w-[720px] flex-col gap-4 px-6 py-6">
              <div className="flex items-center justify-between">
                {activeAgent ? (
                  <span className="inline-flex items-center gap-2 rounded-full bg-canvas-subtle px-3 py-1 text-[12px] text-foreground-muted">
                    <span className={`flex h-4 w-4 items-center justify-center rounded-full ${toneFor(activeAgent.id).swatch}`}>
                      <Icon name="sparkle" size={9} />
                    </span>
                    Med {activeAgent.name}
                  </span>
                ) : (
                  <span />
                )}
                <button
                  type="button"
                  onClick={onReset}
                  className="inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-[12px] text-foreground-subtle transition hover:text-foreground"
                  title="Börja om"
                >
                  <Icon name="plus" size={12} />
                  Ny chatt
                </button>
              </div>

              {messages.map((msg, i) =>
                msg.role === 'user' ? (
                  <div key={i} className="flex flex-col items-end gap-1.5">
                    {msg.attachments && msg.attachments.length > 0 && (
                      <ul className="flex max-w-[78%] flex-wrap justify-end gap-1.5" aria-label="Bifogade filer">
                        {msg.attachments.map((a, j) => (
                          <li
                            key={j}
                            className="inline-flex items-center gap-1.5 rounded-xl border border-default bg-canvas-subtle py-1 pl-1.5 pr-2.5 text-[12px] text-foreground"
                            title={
                              a.text_dropped
                                ? 'Innehållet sparas inte längre i chatten (tråden blev för lång) — bifoga filen igen om du vill fråga om den.'
                                : a.truncated
                                  ? 'Filen var för lång — bara början kunde läsas av chatten.'
                                  : a.kind === 'image'
                                    ? 'Bilden visades för chatten i det här meddelandet.'
                                    : 'Chatten kan läsa filen i resten av samtalet.'
                            }
                          >
                            <span className="flex h-5 w-5 items-center justify-center rounded-md bg-movexum-pastell-bla text-movexum-djupbla">
                              <Icon name={a.kind === 'image' ? 'image' : 'doc'} size={11} />
                            </span>
                            <span className="max-w-[180px] truncate font-medium">{a.name}</span>
                            <span className="text-foreground-subtle">
                              {chatAttachmentTypeLabel(a.mime)}
                              {a.truncated ? ' · kapad' : ''}
                            </span>
                          </li>
                        ))}
                      </ul>
                    )}
                    <div className="max-w-[78%] rounded-2xl rounded-tr-md bg-brand px-4 py-2.5 text-[14.5px] leading-relaxed text-brand-foreground">
                      {msg.content}
                    </div>
                  </div>
                ) : (
                  <div key={i} className="flex justify-start">
                    {/* Full bredd när visualiseringar finns — de ska visas stort över hela ytan. */}
                    <div className={msg.visuals && msg.visuals.length > 0 ? 'w-full min-w-0' : 'max-w-[85%]'}>
                      {msg.steps && msg.steps.length > 0 && (
                        <ActivityTrail items={msg.steps} collapsed />
                      )}
                      <div
                        className="max-w-[640px] text-[14.5px] leading-relaxed text-foreground"
                        dangerouslySetInnerHTML={{
                          __html: chatMarkdownToHtml(msg.content, { citations: citationsFor(msg.sources) })
                        }}
                      />
                      {msg.stopped && (
                        <p className="mt-1.5 text-[12px] text-foreground-subtle">Stoppat av dig — svaret är inte komplett.</p>
                      )}
                      {renderActions(msg.actions)}
                      {renderVisuals(msg.visuals)}
                      {renderGeneratedFiles(msg.generated_files)}
                      {renderSources(msg.content, msg.sources)}
                      {renderApprovalRequest(msg, i === messages.length - 1)}
                      {renderMeetingRequest(msg, i === messages.length - 1)}
                      {renderTurnUsage(msg)}
                    </div>
                  </div>
                )
              )}

              {isPending && (
                <div className="flex justify-start">
                  {/* Fast bredd (inte efter innehållet) så statusraden och knappen står still. */}
                  <div className="w-full max-w-[640px]">
                    {liveText ? (
                      <div
                        className="text-[14.5px] leading-relaxed text-foreground"
                        dangerouslySetInnerHTML={{
                          __html: withStreamCursor(
                            chatMarkdownToHtml(liveText, { citations: liveCitations })
                          )
                        }}
                      />
                    ) : (
                      <LiveStatus steps={liveSteps} thought={liveThought} status={liveStatus} />
                    )}
                    {onStop && <StopButton onStop={onStop} />}
                  </div>
                </div>
              )}

              {/* Köade meddelanden — skrivna medan turen körs, körs i tur och ordning. */}
              {queued.map((q) => (
                <div key={q.id} className="flex justify-end">
                  <div className="group relative max-w-[78%] rounded-2xl rounded-tr-md border border-dashed border-strong bg-canvas-subtle px-4 py-2.5 text-[14.5px] leading-relaxed text-foreground-muted">
                    <span className="mb-1 flex items-center gap-1.5 text-[10.5px] font-semibold uppercase tracking-[0.06em] text-foreground-subtle">
                      <Icon name="clock" size={11} />
                      I kö
                      {onCancelQueued && (
                        <button
                          type="button"
                          onClick={() => onCancelQueued(q.id)}
                          className="ml-1 inline-flex h-4 w-4 items-center justify-center rounded text-foreground-subtle transition hover:bg-canvas-muted hover:text-foreground"
                          aria-label="Ta bort ur kö"
                          title="Ta bort ur kö"
                        >
                          <Icon name="x" size={10} />
                        </button>
                      )}
                    </span>
                    {q.content}
                  </div>
                </div>
              ))}

              <div ref={bottomRef} />
            </div>
            </div>
            {!stickToBottom && (
              <button
                type="button"
                onClick={scrollToBottom}
                className="absolute bottom-4 left-1/2 z-10 inline-flex h-9 w-9 -translate-x-1/2 items-center justify-center rounded-full border border-default bg-surface text-foreground-muted shadow-md shadow-movexum-svart/10 transition hover:border-strong hover:text-foreground"
                title="Till senaste"
                aria-label="Scrolla till senaste meddelandet"
              >
                <Icon name="chevdown" size={18} />
              </button>
            )}
          </div>

          <div className="border-t border-default bg-canvas">
            <div className="mx-auto w-full max-w-[720px] px-6 py-4">
              {inputPill}
              <p className="mt-2 text-center text-[11px] text-foreground-subtle">
                AI drivs av Mistral / Le Chat (EU). Konfidentiella anteckningar exkluderas alltid. Genererade dokument: verifiera innan delning.
              </p>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
