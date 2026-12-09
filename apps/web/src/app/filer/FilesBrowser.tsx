'use client';

import { useMemo, useRef, useState, useTransition } from 'react';
import { DocumentPanel } from '@/components/documents/DocumentPanel';
import { FileDropZone } from '@/components/FileDropZone';
import { Icon } from '@/components/proto/Icon';
import {
  FILE_TOPICS,
  FILE_TOPIC_LABELS,
  resolveFileTopic,
  DEFAULT_FILE_TOPIC,
  type FileTopic
} from '@platform/shared';
import { type UserFileListItem } from '@/lib/actions/files';

type StartupOption = { id: string; name: string };
type View = 'amnen' | 'bolag';

const NO_COMPANY = '__none__';

/** Speglar mime-listan i `lib/user-file-upload.ts` — servern är gränsen. */
const UPLOAD_ACCEPT = '.pptx,.xlsx,.docx,.pdf,.txt,.md,.csv,.png,.jpg,.jpeg,.webp';
/** Varje fil klassas och indexeras av AI vid uppladdning — håll omgången rimlig. */
const MAX_UPLOAD_BATCH = 20;

const KIND_LABEL: Record<string, string> = {
  pptx: 'PowerPoint',
  xlsx: 'Excel',
  docx: 'Word',
  pdf: 'PDF',
  other: 'Fil'
};

function formatBytes(n?: number): string {
  if (!n) return '0 B';
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(0)} kB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

function topicIcon(topic: FileTopic): string {
  return FILE_TOPICS.find((t) => t.id === topic)?.icon ?? 'doc';
}

export default function FilesBrowser({
  initialFiles,
  startups,
  initialView = 'amnen',
  initialOpenKey = null
}: {
  initialFiles: UserFileListItem[];
  startups: StartupOption[];
  /** Djuplänk (`/filer?vy=bolag&bolag=<id>`, t.ex. från Bedömning excellens § 51.3). */
  initialView?: View;
  initialOpenKey?: string | null;
}) {
  const [files, setFiles] = useState<UserFileListItem[]>(initialFiles);
  const [view, setView] = useState<View>(initialView);
  const [openKey, setOpenKey] = useState<string | null>(initialOpenKey);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [isPending, startTransition] = useTransition();
  const [uploading, setUploading] = useState<{ done: number; total: number } | null>(null);
  // Besked från släppytan om filer som inte togs med (fel format).
  const [dropNote, setDropNote] = useState<string | null>(null);
  const [sortQueue, setSortQueue] = useState<UserFileListItem[] | null>(null);
  // Dokument i chatten (§ 64): samma dokumentpanel som i chatten, över sidan.
  const [openDoc, setOpenDoc] = useState<UserFileListItem | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const startupName = useMemo(() => {
    const m = new Map<string, string>();
    for (const s of startups) m.set(s.id, s.name);
    return m;
  }, [startups]);

  async function refresh() {
    const res = await fetch('/api/filer', { cache: 'no-store' });
    if (!res.ok) {
      setError('Kunde inte läsa filer.');
      return;
    }
    const data = (await res.json()) as { files?: UserFileListItem[] };
    setFiles(data.files || []);
  }

  // ── Gruppering ────────────────────────────────────────────────────────────
  const byTopic = useMemo(() => {
    const m = new Map<FileTopic, UserFileListItem[]>();
    for (const t of FILE_TOPICS) m.set(t.id, []);
    for (const f of files) {
      const topic = resolveFileTopic(f.topic);
      m.get(topic)!.push(f);
    }
    return m;
  }, [files]);

  const byCompany = useMemo(() => {
    const m = new Map<string, UserFileListItem[]>();
    for (const f of files) {
      const key = f.startup || NO_COMPANY;
      if (!m.has(key)) m.set(key, []);
      m.get(key)!.push(f);
    }
    return m;
  }, [files]);

  const reviewFiles = useMemo(
    () => files.filter((f) => f.topic_status === 'needs_review'),
    [files]
  );

  const totalBytes = useMemo(
    () => files.reduce((sum, f) => sum + (f.size_bytes || 0), 0),
    [files]
  );

  const folderCount =
    view === 'amnen'
      ? FILE_TOPICS.filter((t) => (byTopic.get(t.id)?.length ?? 0) > 0).length
      : byCompany.size;

  const recent = useMemo(() => files.slice(0, 6), [files]);

  // ── Filåtgärder ─────────────────────────────────────────────────────────
  async function download(f: UserFileListItem) {
    setError(null);
    window.open(`/api/files/${encodeURIComponent(f.id)}`, '_blank', 'noopener,noreferrer');
  }

  async function rename(f: UserFileListItem) {
    const name = window.prompt('Byt filnamn', f.filename);
    if (name == null) return;
    const res = await fetch('/api/filer', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'rename', fileId: f.id, filename: name })
    });
    const data = (await res.json().catch(() => ({}))) as { error?: string };
    if (!res.ok || data.error) setError(data.error || 'Kunde inte byta namn.');
    else await refresh();
  }

  async function remove(f: UserFileListItem) {
    if (!window.confirm(`Radera "${f.filename}"? Detta kan inte ångras.`)) return;
    const res = await fetch('/api/filer', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'delete', fileId: f.id })
    });
    const data = (await res.json().catch(() => ({}))) as { error?: string };
    if (!res.ok || data.error) setError(data.error || 'Kunde inte radera filen.');
    else await refresh();
  }

  /** Laddar upp en eller flera filer, en i taget (filväljaren och dra-och-släpp delar vägen). */
  function uploadFiles(list: File[]) {
    const batch = list.slice(0, MAX_UPLOAD_BATCH);
    if (batch.length === 0) return;
    const skipped = list.length - batch.length;
    setError(null);
    setNotice(null);
    setUploading({ done: 0, total: batch.length });
    startTransition(async () => {
      const failed: string[] = [];
      let uploaded = 0;
      for (const [i, file] of batch.entries()) {
        setUploading({ done: i, total: batch.length });
        const fd = new FormData();
        fd.append('action', 'upload');
        fd.append('file', file);
        try {
          const res = await fetch('/api/filer', { method: 'POST', body: fd });
          const data = (await res.json().catch(() => ({}))) as { error?: string };
          if (!res.ok || data.error) failed.push(`${file.name}: ${data.error || `HTTP ${res.status}`}`);
          else uploaded += 1;
        } catch {
          failed.push(`${file.name}: ingen kontakt med servern`);
        }
      }
      if (uploaded > 0) await refresh();
      setUploading(null);
      if (fileInputRef.current) fileInputRef.current.value = '';

      const problems: string[] = [];
      if (failed.length === 1 && batch.length === 1) problems.push(failed[0].slice(failed[0].indexOf(': ') + 2));
      else if (failed.length > 0) {
        problems.push(
          `${failed.length} av ${batch.length} filer kunde inte laddas upp. ${failed.slice(0, 3).join(' · ')}${failed.length > 3 ? ' …' : ''}`
        );
      }
      if (skipped > 0) {
        problems.push(`Högst ${MAX_UPLOAD_BATCH} filer laddas upp åt gången — ${skipped} togs inte med.`);
      }
      if (problems.length > 0) setError(problems.join(' '));
      if (uploaded > 1) setNotice(`${uploaded} filer uppladdade.`);
    });
  }

  function onUploadChange(e: React.ChangeEvent<HTMLInputElement>) {
    setDropNote(null);
    uploadFiles(Array.from(e.target.files ?? []));
  }

  function sortWithAi() {
    setError(null);
    setNotice(null);
    startTransition(async () => {
      const res = await fetch('/api/filer', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'categorize-all' })
      });
      const data = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok || data.error) setError(data.error || 'Kunde inte kategorisera filerna.');
      else await refresh();
    });
  }

  function indexForChat() {
    setError(null);
    setNotice(null);
    startTransition(async () => {
      const res = await fetch('/api/filer', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'index-my-files' })
      });
      const data = (await res.json().catch(() => ({}))) as { error?: string; indexed?: number; skipped?: number };
      if (!res.ok || data.error) {
        setError(data.error || 'Kunde inte indexera filerna.');
        return;
      }
      await refresh();
      const parts: string[] = [];
      if (data.indexed) parts.push(`${data.indexed} fil${data.indexed === 1 ? '' : 'er'} sökbara i chatten`);
      if (data.skipped) parts.push(`${data.skipped} hoppades över (ingen text kunde läsas ut — t.ex. bild eller skannad PDF)`);
      setNotice(parts.length ? parts.join(' · ') : 'Inga nya filer att indexera.');
    });
  }

  // ── Render-hjälpare ────────────────────────────────────────────────────────
  const selectedFiles: UserFileListItem[] | null = useMemo(() => {
    if (!openKey) return null;
    if (view === 'amnen') return byTopic.get(openKey as FileTopic) ?? [];
    return byCompany.get(openKey) ?? [];
  }, [openKey, view, byTopic, byCompany]);

  const selectedLabel =
    openKey == null
      ? ''
      : view === 'amnen'
        ? FILE_TOPIC_LABELS[openKey as FileTopic]
        : openKey === NO_COMPANY
          ? 'Utan bolag'
          : startupName.get(openKey) ?? 'Bolag';

  function switchView(next: View) {
    setView(next);
    setOpenKey(null);
  }

  return (
    <FileDropZone
      size="page"
      multiple
      accept={UPLOAD_ACCEPT}
      onFiles={uploadFiles}
      onMessage={setDropNote}
      disabled={isPending || Boolean(openDoc) || Boolean(sortQueue)}
      label="Släpp filerna för att ladda upp dem"
      className="space-y-6 rounded-3xl"
    >
      {openDoc && (
        <DocumentPanel
          key={openDoc.id}
          variant="modal"
          file={{
            user_file_id: openDoc.id,
            filename: openDoc.filename,
            mime: openDoc.mime || '',
            doc_kind: openDoc.doc_kind || 'other',
            size_bytes: openDoc.size_bytes || 0,
            editable: true
          }}
          onClose={() => {
            setOpenDoc(null);
            void refresh();
          }}
        />
      )}
      {/* Topprad: beskrivning + åtgärder */}
      <div className="rounded-3xl border border-default bg-gradient-to-br from-canvas-subtle to-surface p-5 dark:from-brand/10">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="min-w-0">
            <p className="text-sm text-foreground-muted">
              Allt material samlat — sorterat på ämne eller bolag av AI, redo att dela och ladda
              ner. Dra filer från datorn och släpp dem var som helst på sidan för att ladda upp.
            </p>
            <p className="mt-2 text-xs text-foreground-subtle">
              {files.length} filer · {folderCount} mappar · {formatBytes(totalBytes)} totalt
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={sortWithAi}
              disabled={isPending}
              className="inline-flex items-center gap-2 rounded-xl border border-default px-3 py-2 text-[13px] font-medium text-foreground transition hover:border-strong disabled:opacity-50"
            >
              <Icon name="sparkle" size={14} />
              Sortera med AI
            </button>
            <button
              type="button"
              onClick={indexForChat}
              disabled={isPending}
              title="Gör dina filer (PDF, Excel, Word, PowerPoint, text) sökbara i AI-chatten"
              className="inline-flex items-center gap-2 rounded-xl border border-default px-3 py-2 text-[13px] font-medium text-foreground transition hover:border-strong disabled:opacity-50"
            >
              <Icon name="search" size={14} />
              Gör sökbara i chatten
            </button>
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              disabled={isPending}
              className="inline-flex items-center gap-2 rounded-xl bg-brand px-3 py-2 text-[13px] font-medium text-brand-foreground transition hover:bg-brand-hover disabled:opacity-50"
            >
              <Icon name="upload" size={14} />
              {uploading
                ? uploading.total > 1
                  ? `Laddar upp ${uploading.done + 1} av ${uploading.total}…`
                  : 'Laddar upp…'
                : 'Ladda upp'}
            </button>
            <input
              ref={fileInputRef}
              type="file"
              className="hidden"
              multiple
              accept={UPLOAD_ACCEPT}
              onChange={onUploadChange}
            />
          </div>
        </div>
      </div>

      {error && (
        <div className="rounded-xl bg-movexum-pastell-orange px-3 py-2 text-[12.5px] text-movexum-morkorange">
          {error}
        </div>
      )}

      {dropNote && (
        <div role="alert" className="rounded-xl bg-movexum-pastell-orange px-3 py-2 text-[12.5px] text-movexum-morkorange">
          {dropNote}
        </div>
      )}

      {notice && (
        <div className="rounded-xl bg-movexum-pastell-gron px-3 py-2 text-[12.5px] text-movexum-morkgron">
          {notice}
        </div>
      )}

      {/* Granskningsbanner — AI osäker på var filer hör hemma */}
      {reviewFiles.length > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-default bg-canvas-subtle px-4 py-3">
          <div className="flex items-center gap-2.5 text-[13px] text-foreground">
            <span className="flex h-7 w-7 items-center justify-center rounded-full bg-canvas-muted text-foreground-muted">
              <Icon name="alert" size={15} />
            </span>
            <span>
              AI:n är osäker på var{' '}
              <strong className="font-semibold">{reviewFiles.length}</strong>{' '}
              {reviewFiles.length === 1 ? 'fil' : 'filer'} hör hemma. Vill du bekräfta?
            </span>
          </div>
          <button
            type="button"
            onClick={() => setSortQueue(reviewFiles)}
            className="inline-flex items-center gap-1.5 rounded-lg bg-brand px-3 py-1.5 text-[13px] font-medium text-brand-foreground transition hover:bg-brand-hover"
          >
            Granska
          </button>
        </div>
      )}

      {/* Vy-växel: Ämnen / Bolag */}
      <div className="inline-flex rounded-xl border border-default bg-surface p-1">
        {(['amnen', 'bolag'] as View[]).map((v) => (
          <button
            key={v}
            type="button"
            onClick={() => switchView(v)}
            className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-[13px] font-medium transition ${
              view === v
                ? 'bg-brand text-brand-foreground'
                : 'text-foreground-muted hover:text-foreground'
            }`}
          >
            <Icon name={v === 'amnen' ? 'inbox' : 'briefcase'} size={14} />
            {v === 'amnen' ? 'Ämnen' : 'Bolag'}
          </button>
        ))}
      </div>

      {/* Mappgrid */}
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
        {view === 'amnen'
          ? FILE_TOPICS.map((t) => {
              const items = byTopic.get(t.id) ?? [];
              const bytes = items.reduce((s, f) => s + (f.size_bytes || 0), 0);
              return (
                <FolderCard
                  key={t.id}
                  icon={t.icon}
                  label={t.label}
                  count={items.length}
                  bytes={bytes}
                  active={openKey === t.id}
                  onClick={() => setOpenKey(openKey === t.id ? null : t.id)}
                />
              );
            })
          : Array.from(byCompany.entries())
              .sort((a, b) => b[1].length - a[1].length)
              .map(([key, items]) => {
                const bytes = items.reduce((s, f) => s + (f.size_bytes || 0), 0);
                const label =
                  key === NO_COMPANY ? 'Utan bolag' : startupName.get(key) ?? 'Bolag';
                return (
                  <FolderCard
                    key={key}
                    icon={key === NO_COMPANY ? 'inbox' : 'briefcase'}
                    label={label}
                    count={items.length}
                    bytes={bytes}
                    active={openKey === key}
                    onClick={() => setOpenKey(openKey === key ? null : key)}
                  />
                );
              })}
      </div>

      {/* Vald mapp ELLER senaste filer */}
      <section>
        <div className="mb-3 flex items-center justify-between">
          <h2 className="font-heading text-[15px] font-semibold text-foreground">
            {openKey ? selectedLabel : 'Senaste filer'}
          </h2>
          {openKey ? (
            <button
              type="button"
              onClick={() => setOpenKey(null)}
              className="text-[12.5px] text-foreground-subtle hover:text-foreground"
            >
              Visa senaste
            </button>
          ) : (
            <span className="text-[12.5px] text-foreground-subtle">i alla mappar</span>
          )}
        </div>

        {(openKey ? selectedFiles ?? [] : recent).length === 0 ? (
          <div className="rounded-2xl border border-dashed border-default bg-canvas-subtle px-6 py-12 text-center">
            <p className="font-heading text-[15px] font-semibold text-foreground">
              {files.length === 0 ? 'Inga filer än' : 'Inga filer i den här mappen'}
            </p>
            <p className="mt-1 text-[13px] text-foreground-subtle">
              {files.length === 0
                ? 'Be en agent i chatten att ta fram en rapport, eller ladda upp en fil.'
                : 'Ladda upp en fil eller låt AI:n sortera om.'}
            </p>
          </div>
        ) : (
          <ul className="flex flex-col gap-2">
            {(openKey ? selectedFiles ?? [] : recent).map((f) => (
              <FileRow
                key={f.id}
                file={f}
                companyName={f.startup ? startupName.get(f.startup) : undefined}
                onOpen={f.editable ? () => setOpenDoc(f) : undefined}
                onDownload={() => download(f)}
                onRename={() => rename(f)}
                onRemove={() => remove(f)}
                onMove={() => setSortQueue([f])}
              />
            ))}
          </ul>
        )}
      </section>

      <p className="text-center text-[11px] text-foreground-subtle">
        Ämnen sätts av AI (Mistral, EU-suveränt) — verifiera innan delning. Filerna lagras
        EU-suveränt och är bara synliga för dig.
      </p>

      {sortQueue && (
        <FileSortDialog
          queue={sortQueue}
          startups={startups}
          onClose={() => setSortQueue(null)}
          onSaved={async () => {
            await refresh();
          }}
        />
      )}
    </FileDropZone>
  );
}

// ── Mappkort ──────────────────────────────────────────────────────────────
function FolderCard({
  icon,
  label,
  count,
  bytes,
  active,
  onClick
}: {
  icon: string;
  label: string;
  count: number;
  bytes: number;
  active: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={`flex items-center gap-3 rounded-2xl border bg-surface p-4 text-left transition ${
        active ? 'border-brand ring-1 ring-brand/30' : 'border-default hover:border-strong'
      }`}
    >
      <span className="flex h-10 w-10 flex-shrink-0 items-center justify-center rounded-xl bg-canvas-muted text-foreground-muted">
        <Icon name={icon} size={18} />
      </span>
      <span className="min-w-0 flex-1">
        <span className="block truncate text-[13.5px] font-semibold text-foreground">{label}</span>
        <span className="block text-[11.5px] text-foreground-subtle">
          {count} {count === 1 ? 'fil' : 'filer'}
          {bytes > 0 ? ` · ${formatBytes(bytes)}` : ''}
        </span>
      </span>
      <Icon name="chevron" size={14} />
    </button>
  );
}

// ── Filrad ──────────────────────────────────────────────────────────────────
function FileRow({
  file,
  companyName,
  onOpen,
  onDownload,
  onRename,
  onRemove,
  onMove
}: {
  file: UserFileListItem;
  companyName?: string;
  /** Dokument med sparad struktur öppnas och redigeras direkt (§ 64). */
  onOpen?: () => void;
  onDownload: () => void;
  onRename: () => void;
  onRemove: () => void;
  onMove: () => void;
}) {
  const kind = file.doc_kind || 'other';
  const topic = resolveFileTopic(file.topic);
  const aiSorted = file.topic_status === 'auto';
  return (
    <li className="flex items-center gap-3 rounded-2xl border border-default bg-surface px-3 py-2.5 transition hover:border-strong">
      <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-canvas-muted text-foreground-muted">
        <Icon name={topicIcon(topic)} size={16} />
      </span>
      <div className="min-w-0 flex-1">
        {onOpen ? (
          <button
            type="button"
            onClick={onOpen}
            className="block max-w-full truncate text-left text-[13.5px] font-medium text-foreground transition hover:text-link"
            title="Öppna och redigera"
          >
            {file.filename}
          </button>
        ) : (
          <p className="truncate text-[13.5px] font-medium text-foreground">{file.filename}</p>
        )}
        <p className="flex flex-wrap items-center gap-x-1.5 text-[11.5px] text-foreground-subtle">
          <span>{KIND_LABEL[kind]}</span>
          {file.size_bytes ? <span>· {formatBytes(file.size_bytes)}</span> : null}
          <span>· {FILE_TOPIC_LABELS[topic]}</span>
          {companyName ? <span>· {companyName}</span> : null}
          {aiSorted ? (
            <span className="inline-flex items-center gap-0.5 text-foreground-subtle">
              · <Icon name="sparkle" size={10} /> AI
            </span>
          ) : null}
          {file.source === 'agent_generated' ? <span>· genererad</span> : null}
        </p>
      </div>
      {onOpen && <RowButton title="Öppna och redigera" icon="eye" onClick={onOpen} />}
      <RowButton title="Byt ämne" icon="filter" onClick={onMove} />
      <RowButton title="Ladda ned" icon="download" onClick={onDownload} />
      <RowButton title="Byt namn" icon="pencil" onClick={onRename} />
      <RowButton title="Radera" icon="trash" onClick={onRemove} danger />
    </li>
  );
}

function RowButton({
  title,
  icon,
  onClick,
  danger
}: {
  title: string;
  icon: string;
  onClick: () => void;
  danger?: boolean;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      title={title}
      aria-label={title}
      className={`flex h-8 w-8 items-center justify-center rounded-lg text-foreground-subtle transition ${
        danger
          ? 'hover:bg-movexum-pastell-orange hover:text-movexum-morkorange'
          : 'hover:bg-canvas-muted hover:text-foreground'
      }`}
    >
      <Icon name={icon} size={15} />
    </button>
  );
}

// ── Osäkerhetsdialog / flytta-dialog (människa-i-loopen) ─────────────────────
function FileSortDialog({
  queue,
  startups,
  onClose,
  onSaved
}: {
  queue: UserFileListItem[];
  startups: StartupOption[];
  onClose: () => void;
  onSaved: () => Promise<void>;
}) {
  const [index, setIndex] = useState(0);
  const file = queue[index];
  const [topic, setTopic] = useState<FileTopic>(resolveFileTopic(file?.topic));
  const [company, setCompany] = useState<string>(file?.startup || '');
  const [isPending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);

  function loadFile(i: number) {
    const f = queue[i];
    setIndex(i);
    setTopic(resolveFileTopic(f?.topic));
    setCompany(f?.startup || '');
    setError(null);
  }

  function save() {
    if (!file) return;
    setError(null);
    startTransition(async () => {
      const res = await fetch('/api/filer', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'set-topic', fileId: file.id, topic, startupId: company || null })
      });
      const data = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok || data.error) {
        setError(data.error || 'Kunde inte spara ämnet.');
        return;
      }
      await onSaved();
      if (index + 1 < queue.length) loadFile(index + 1);
      else onClose();
    });
  }

  if (!file) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-movexum-svart/40 p-4"
      role="dialog"
      aria-modal="true"
      onClick={onClose}
    >
      <div
        className="w-full max-w-md rounded-3xl border border-default bg-surface p-6 shadow-movexum-svart/20"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="mb-4 flex items-start justify-between gap-3">
          <div>
            <h3 className="font-heading text-base font-semibold text-foreground">
              Var hör filen hemma?
            </h3>
            <p className="mt-0.5 text-[12.5px] text-foreground-subtle">
              {queue.length > 1 ? `Fil ${index + 1} av ${queue.length} · ` : ''}
              {file.topic_status === 'needs_review'
                ? 'AI:n var osäker — välj ämne.'
                : 'Flytta filen till ett annat ämne.'}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="flex h-8 w-8 items-center justify-center rounded-lg text-foreground-subtle transition hover:bg-canvas-muted hover:text-foreground"
            aria-label="Stäng"
          >
            <Icon name="close" size={16} />
          </button>
        </div>

        <p className="mb-4 truncate rounded-xl bg-canvas-subtle px-3 py-2 text-[13px] font-medium text-foreground">
          {file.filename}
        </p>

        <label className="mb-1 block text-[12px] font-medium text-foreground-muted">Ämne</label>
        <select
          value={topic}
          onChange={(e) => setTopic(e.target.value as FileTopic)}
          className="mb-4 w-full rounded-xl border border-default bg-surface px-3 py-2 text-[13.5px] text-foreground focus:border-strong focus:outline-none"
        >
          {FILE_TOPICS.map((t) => (
            <option key={t.id} value={t.id}>
              {t.label}
            </option>
          ))}
        </select>

        <label className="mb-1 block text-[12px] font-medium text-foreground-muted">
          Bolag (valfritt)
        </label>
        <select
          value={company}
          onChange={(e) => setCompany(e.target.value)}
          className="mb-4 w-full rounded-xl border border-default bg-surface px-3 py-2 text-[13.5px] text-foreground focus:border-strong focus:outline-none"
        >
          <option value="">Inget bolag</option>
          {startups.map((s) => (
            <option key={s.id} value={s.id}>
              {s.name}
            </option>
          ))}
        </select>

        {error && (
          <div className="mb-3 rounded-xl bg-movexum-pastell-orange px-3 py-2 text-[12.5px] text-movexum-morkorange">
            {error}
          </div>
        )}

        <div className="flex items-center justify-end gap-2">
          <button
            type="button"
            onClick={onClose}
            className="rounded-xl border border-default px-3 py-2 text-[13px] font-medium text-foreground transition hover:border-strong"
          >
            Avbryt
          </button>
          <button
            type="button"
            onClick={save}
            disabled={isPending}
            className="inline-flex items-center gap-2 rounded-xl bg-brand px-3 py-2 text-[13px] font-medium text-brand-foreground transition hover:bg-brand-hover disabled:opacity-50"
          >
            <Icon name="check" size={14} />
            {index + 1 < queue.length ? 'Spara & nästa' : 'Spara'}
          </button>
        </div>

        {DEFAULT_FILE_TOPIC === topic && (
          <p className="mt-3 text-[11px] text-foreground-subtle">
            Tips: välj ett mer specifikt ämne så hamnar filen i rätt mapp.
          </p>
        )}
      </div>
    </div>
  );
}
