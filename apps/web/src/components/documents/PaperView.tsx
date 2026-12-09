'use client';

import { useState } from 'react';
import type { DocumentSpec, LetterSpec, SectionSpec } from '@/lib/documents/types';
import type { DocumentPhotoRef } from '@/lib/documents/doc-edit';
import { NEW_CALLOUT, NEW_CHART, NEW_KPIS, NEW_QUOTE, NEW_TABLE, moveItem, newSection, paperCoverSlot } from '@/lib/documents/doc-layout';
import { DocLogo } from './DocLogo';
import { AI_DISCLAIMER, letterDate } from '@/lib/documents/brand';
import { Icon } from '@/components/proto/Icon';
import { EditableText, Opt } from './EditableText';
import { BulletList, CalloutBox, ChartBlock, ChartDataEditor, DataTable, KpiRow, QuoteBlock, Tool } from './DocBlocks';
import { AppearanceBar } from './DeckView';
import { PhotoPicker, bankPhotoUrl, usePhotoBank } from './SlidePhoto';

// Rapport, PDF och brev i dokumentpanelen (§ 64): omslag + löpande sida i
// samma ordning som renderarna (render-pdf.ts / render-docx.ts). Sidbrytningar
// visas inte — texten flödar som en lång sida; den nedladdade filen bryter
// sidor själv.

const pt = (n: number) => `${(n / 12).toFixed(3)}em`;

type ElementKey = 'paragraphs' | 'bullets' | 'kpis' | 'chart' | 'table' | 'callout' | 'quote';

const ELEMENTS: Array<{ key: ElementKey; label: string }> = [
  { key: 'paragraphs', label: 'Text' },
  { key: 'bullets', label: 'Punkter' },
  { key: 'kpis', label: 'Nyckeltal' },
  { key: 'chart', label: 'Diagram' },
  { key: 'table', label: 'Tabell' },
  { key: 'callout', label: 'Insikt' },
  { key: 'quote', label: 'Citat' }
];

function has(s: SectionSpec, key: ElementKey): boolean {
  if (key === 'paragraphs' || key === 'bullets' || key === 'kpis') return !!s[key]?.length;
  return !!s[key];
}

function Section({
  section,
  index,
  count,
  onChange,
  onMove,
  onRemove,
  onInsertAfter,
  epoch
}: {
  section: SectionSpec;
  index: number;
  count: number;
  epoch: number;
  onChange?: (next: SectionSpec) => void;
  onMove: (to: number) => void;
  onRemove: () => void;
  onInsertAfter: () => void;
}) {
  const [menu, setMenu] = useState(false);
  const [editChart, setEditChart] = useState(false);
  const set = (patch: Partial<SectionSpec>) => onChange?.({ ...section, ...patch });
  const size = section.level === 3 ? 13 : section.level === 2 ? 16 : 22;
  const paragraphs = section.paragraphs ?? [];

  function toggle(key: ElementKey) {
    const next: SectionSpec = { ...section };
    if (has(section, key)) delete next[key];
    else if (key === 'paragraphs') next.paragraphs = ['Skriv texten här.'];
    else if (key === 'bullets') next.bullets = ['Skriv en punkt'];
    else if (key === 'kpis') next.kpis = NEW_KPIS.map((k) => ({ ...k }));
    else if (key === 'chart') next.chart = structuredClone(NEW_CHART);
    else if (key === 'table') next.table = structuredClone(NEW_TABLE);
    else if (key === 'callout') next.callout = { ...NEW_CALLOUT };
    else next.quote = { ...NEW_QUOTE };
    onChange?.(next);
    setMenu(false);
  }

  return (
    <section className="mx-paper-section mx-doc-hover mx-doc-zone">
      {onChange && (
        <span className="mx-doc-tools" style={{ top: -4 }}>
          <Tool onClick={() => setMenu((v) => !v)} title="Lägg till eller ta bort innehåll i avsnittet">
            <Icon name="plus" size={11} /> Innehåll
          </Tool>
          {index > 0 && (
            <Tool onClick={() => onMove(index - 1)} title="Flytta avsnittet uppåt">
              ↑
            </Tool>
          )}
          {index < count - 1 && (
            <Tool onClick={() => onMove(index + 1)} title="Flytta avsnittet nedåt">
              ↓
            </Tool>
          )}
          <Tool onClick={onInsertAfter} title="Nytt avsnitt under">
            <Icon name="plus" size={11} /> Avsnitt
          </Tool>
          {count > 1 && (
            <Tool onClick={onRemove} title="Ta bort avsnittet">
              <Icon name="trash" size={11} />
            </Tool>
          )}
        </span>
      )}
      {menu && onChange && (
        <div className="mb-2 flex flex-wrap items-center gap-1.5 rounded-lg border border-default bg-surface p-2 text-[12px] text-foreground-muted">
          <span className="mr-1">I avsnittet</span>
          {ELEMENTS.map((el) => {
            const on = has(section, el.key);
            return (
              <button
                key={el.key}
                type="button"
                aria-pressed={on}
                onClick={() => toggle(el.key)}
                className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-1 transition ${
                  on ? 'border-strong bg-canvas-muted text-foreground' : 'border-default hover:border-strong hover:text-foreground'
                }`}
              >
                <Icon name={on ? 'check' : 'plus'} size={11} />
                {el.label}
              </button>
            );
          })}
          <select
            value={section.level ?? 1}
            onChange={(e) => set({ level: Number(e.target.value) as 1 | 2 | 3 })}
            className="ml-auto rounded-md border border-default bg-surface px-2 py-1 text-[12px] text-foreground"
            aria-label="Rubriknivå"
          >
            <option value={1}>Rubrik 1</option>
            <option value={2}>Rubrik 2</option>
            <option value={3}>Rubrik 3</option>
          </select>
        </div>
      )}

      {(section.heading || onChange) && (
        <Opt empty={!section.heading} className="mx-doc-h" style={{ fontSize: pt(size), color: section.level === 3 ? 'var(--doc-soft)' : undefined, lineHeight: 1.25 }}>
          <EditableText value={section.heading || ''} onChange={onChange ? (v) => set({ heading: v || undefined }) : undefined} placeholder="Rubrik" multiline />
        </Opt>
      )}
      {paragraphs.map((p, i) => (
        <div key={i} className="mx-paper-p mx-doc-hover">
          {onChange && (
            <span className="mx-doc-tools">
              <Tool onClick={() => set({ paragraphs: [...paragraphs.slice(0, i + 1), '', ...paragraphs.slice(i + 1)] })} title="Nytt stycke under">
                <Icon name="plus" size={11} />
              </Tool>
              <Tool onClick={() => set({ paragraphs: paragraphs.filter((_, j) => j !== i) })} title="Ta bort stycket">
                <Icon name="x" size={11} />
              </Tool>
            </span>
          )}
          <EditableText
            value={p}
            onChange={onChange ? (v) => set({ paragraphs: paragraphs.map((x, j) => (j === i ? v : x)) }) : undefined}
            placeholder="Skriv ett stycke"
            multiline
            onBackspaceEmpty={onChange ? () => set({ paragraphs: paragraphs.filter((_, j) => j !== i) }) : undefined}
          />
        </div>
      ))}
      {!!section.bullets?.length && (
        <BulletList items={section.bullets} onChange={onChange ? (next) => set({ bullets: next }) : undefined} variant="page" />
      )}
      {!!section.kpis?.length && (
        <div className="mx-paper-block">
          <KpiRow kpis={section.kpis} onChange={onChange ? (next) => set({ kpis: next }) : undefined} valueEm={2.4} widthEm={37} />
        </div>
      )}
      {section.callout && (
        <div className="mx-paper-block">
          <CalloutBox callout={section.callout} onChange={onChange ? (next) => set({ callout: next }) : undefined} bodyEm={0.9} />
        </div>
      )}
      {section.quote && (
        <div className="mx-paper-block" style={{ borderLeft: '2px solid var(--doc-accent)', paddingLeft: '1.4em' }}>
          <QuoteBlock quote={section.quote} onChange={onChange ? (next) => set({ quote: next }) : undefined} textEm={1.25} />
        </div>
      )}
      {section.chart && (
        <div className="mx-paper-block">
          <ChartBlock chart={section.chart} ratio={2.3} onEdit={onChange ? () => setEditChart(true) : undefined} />
          {editChart && onChange && (
            <div className="mt-2">
              <ChartDataEditor epoch={epoch} chart={section.chart} onChange={(next) => set({ chart: next })} onClose={() => setEditChart(false)} />
            </div>
          )}
        </div>
      )}
      {section.table && (section.table.columns.length > 0 || section.table.rows.length > 0) && (
        <div className="mx-paper-block" style={{ fontSize: '0.82em' }}>
          <DataTable table={section.table} onChange={onChange ? (next) => set({ table: next }) : undefined} />
        </div>
      )}
    </section>
  );
}

function Lines({
  value,
  onChange,
  placeholder,
  className,
  style
}: {
  value: string[];
  onChange?: (next: string[] | undefined) => void;
  placeholder: string;
  className?: string;
  style?: React.CSSProperties;
}) {
  if (!value.length && !onChange) return null;
  return (
    <div className={className} style={style}>
      <EditableText
        value={value.join('\n')}
        onChange={
          onChange
            ? (v) => {
                const lines = v.split('\n').map((l) => l.trim()).filter(Boolean).slice(0, 8);
                onChange(lines.length ? lines : undefined);
              }
            : undefined
        }
        placeholder={placeholder}
        multiline
      />
    </div>
  );
}

function Letter({ spec, onChange, sections }: { spec: DocumentSpec; onChange?: (next: DocumentSpec) => void; sections: React.ReactNode }) {
  const letter = spec.letter ?? {};
  const set = (patch: Partial<LetterSpec>) => onChange?.({ ...spec, letter: { ...letter, ...patch } });
  const line = (key: 'place' | 'date' | 'reference' | 'greeting' | 'closing') => (onChange ? (v: string) => set({ [key]: v.trim() || undefined }) : undefined);
  const sig = letter.signature;
  const setSig = (patch: Partial<NonNullable<LetterSpec['signature']>>) => {
    const next = { name: sig?.name || '', ...sig, ...patch };
    set({ signature: next.name.trim() ? next : undefined });
  };
  return (
    <div className="mx-paper">
      <div className="mx-paper-body">
        <div className="mx-doc-zone" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: '2em' }}>
          <div>
            <DocLogo dark={false} em={1.67} />
            <Lines
              value={letter.sender ?? []}
              onChange={onChange ? (v) => set({ sender: v }) : undefined}
              placeholder="Avsändare"
              style={{ fontSize: pt(8.5), color: 'var(--doc-muted)', marginTop: '0.9em' }}
            />
          </div>
          <div style={{ textAlign: 'right', fontSize: pt(9.5), color: 'var(--doc-soft)' }}>
            <span style={{ display: 'inline-flex', gap: '0.4em' }}>
              <EditableText inline value={letter.place || ''} onChange={line('place')} placeholder="Ort" />
              <EditableText inline value={letter.date || (onChange ? '' : letterDate())} onChange={line('date')} placeholder={letterDate()} />
            </span>
            {(letter.reference || onChange) && (
              <Opt empty={!letter.reference} style={{ fontSize: pt(8.5), color: 'var(--doc-muted)', marginTop: '0.3em', display: 'flex', gap: '0.4em', justifyContent: 'flex-end' }}>
                {letter.reference ? <span>Vår referens:</span> : null}
                <EditableText inline value={letter.reference || ''} onChange={line('reference')} placeholder="Vår referens" />
              </Opt>
            )}
          </div>
        </div>
        <div style={{ borderTop: '1px solid var(--doc-rule)', margin: '1.2em 0 3em' }} />
        <Lines
          value={letter.recipient ?? []}
          onChange={onChange ? (v) => set({ recipient: v }) : undefined}
          placeholder={'Mottagare\nOrganisation\nAdress'}
          style={{ fontSize: pt(10.5), lineHeight: 1.35, marginBottom: '2.4em' }}
        />
        <div className="mx-doc-h" style={{ fontSize: pt(15), marginBottom: '1em' }}>
          <EditableText value={spec.title} onChange={onChange ? (v) => onChange({ ...spec, title: v }) : undefined} placeholder="Ämne" multiline />
        </div>
        {(letter.greeting || onChange) && (
          <div className="mx-paper-p">
            <EditableText value={letter.greeting || ''} onChange={line('greeting')} placeholder="Hej," />
          </div>
        )}
        {sections}
        <div className="mx-paper-p" style={{ marginTop: '2em' }}>
          <EditableText value={letter.closing || (onChange ? '' : 'Med vänliga hälsningar')} onChange={line('closing')} placeholder="Med vänliga hälsningar" />
        </div>
        {(sig || onChange) && (
          <div className="mx-doc-zone" style={{ marginTop: '2.2em' }}>
            <div className="mx-doc-h" style={{ fontSize: pt(11) }}>
              <EditableText value={sig?.name || ''} onChange={onChange ? (v) => setSig({ name: v }) : undefined} placeholder="Namn" />
            </div>
            {(['title', 'organization', 'email', 'phone'] as const).map((k) =>
              sig?.[k] || (onChange && sig?.name) ? (
                <Opt key={k} empty={!sig?.[k]} style={{ fontSize: pt(9.5), color: 'var(--doc-soft)', lineHeight: 1.35 }}>
                  <EditableText
                    value={sig?.[k] || ''}
                    onChange={onChange ? (v) => setSig({ [k]: v.trim() || undefined }) : undefined}
                    placeholder={{ title: 'Titel', organization: 'Organisation', email: 'E-post', phone: 'Telefon' }[k]}
                  />
                </Opt>
              ) : null
            )}
          </div>
        )}
        <div className="mx-paper-foot">{AI_DISCLAIMER}</div>
      </div>
    </div>
  );
}

export function PaperView({
  spec,
  photos,
  onChange,
  epoch = 0
}: {
  spec: DocumentSpec;
  photos: DocumentPhotoRef[];
  onChange?: (next: DocumentSpec) => void;
  epoch?: number;
}) {
  const sections = spec.sections ?? [];
  const [broken, setBroken] = useState<string | null>(null);
  // Fotoväljaren för omslaget: bildbankens foton hämtas första gången den öppnas.
  const [photoOpen, setPhotoOpen] = useState(false);
  const bank = usePhotoBank(photoOpen);
  const setSections = (next: SectionSpec[]) => onChange?.({ ...spec, sections: next });
  const meta = onChange ? (patch: Partial<DocumentSpec>) => onChange({ ...spec, ...patch }) : undefined;
  // Omslagets foto enligt SAMMA regel som renderarna: bortvalt ⇒ inget,
  // valt ⇒ det, annars plattformens foto.
  const slot = paperCoverSlot(spec);
  const photo = slot === null ? undefined : typeof slot === 'string' ? bankPhotoUrl(slot) : photos[0]?.url;

  const body = (
    <>
      {sections.map((s, i) => (
        <Section
          key={i}
          section={s}
          index={i}
          count={sections.length}
          epoch={epoch}
          onChange={onChange ? (next) => setSections(sections.map((x, j) => (j === i ? next : x))) : undefined}
          onMove={(to) => setSections(moveItem(sections, i, to))}
          onRemove={() => setSections(sections.filter((_, j) => j !== i))}
          onInsertAfter={() => setSections([...sections.slice(0, i + 1), newSection(), ...sections.slice(i + 1)])}
        />
      ))}
      {onChange && (
        <button
          type="button"
          onClick={() => setSections([...sections, newSection()])}
          className="mt-6 inline-flex items-center gap-1.5 rounded-lg border border-dashed border-strong bg-surface px-3 py-1.5 text-[12px] font-medium text-foreground-muted transition hover:text-foreground"
          style={{ fontFamily: 'var(--font-body)' }}
        >
          <Icon name="plus" size={12} /> Nytt avsnitt
        </button>
      )}
    </>
  );

  return (
    <div className="min-h-0 flex-1 overflow-y-auto bg-canvas-subtle p-4 md:p-6">
      <div className="mx-papers">
        {spec.letter ? (
          <Letter spec={spec} onChange={onChange} sections={body} />
        ) : (
          <>
            {meta && (
              <div className="mb-3 rounded-xl border border-default bg-surface p-3">
                <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
                  <AppearanceBar spec={spec} onChange={meta} />
                  <button
                    type="button"
                    className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-[12px] font-medium transition ${
                      photoOpen
                        ? 'border-strong bg-canvas-muted text-foreground'
                        : 'border-default bg-surface text-foreground-muted hover:border-strong hover:text-foreground'
                    }`}
                    onClick={() => {
                      if (!photoOpen) bank.retry();
                      setPhotoOpen((v) => !v);
                    }}
                    aria-expanded={photoOpen}
                    title="Välj foto ur bildbanken för omslaget, eller ta bort bilden"
                  >
                    <Icon name="image" size={12} /> Byt bild
                  </button>
                </div>
                {photoOpen && (
                  <PhotoPicker
                    photos={bank.photos}
                    error={bank.error}
                    value={spec.cover_photo}
                    allowAuto
                    onPick={(next) => meta({ cover_photo: next })}
                    onClose={() => setPhotoOpen(false)}
                  />
                )}
              </div>
            )}
            <div className="mx-paper">
              <div className="mx-paper-cover mx-doc-zone" style={{ position: 'relative' }}>
                {photo && broken !== photo && (
                  <>
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img className="mx-slide-photo" src={photo} alt="" draggable={false} onError={() => setBroken(photo)} />
                    <div className="mx-slide-shade" style={{ opacity: 0.5 }} />
                  </>
                )}
                <div style={{ position: 'relative', zIndex: 1, display: 'flex', flexDirection: 'column', flex: 1 }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                    <DocLogo dark em={1.33} />
                    {spec.eyebrow?.trim() ? (
                      <span style={{ fontSize: pt(7.5), letterSpacing: '0.22em', textTransform: 'uppercase', color: 'var(--doc-on-feature-soft)', marginLeft: 'auto' }}>
                        {spec.eyebrow}
                      </span>
                    ) : null}
                  </div>
                  <div style={{ flex: 1 }} />
                  <div className="mx-doc-h" style={{ fontSize: pt(spec.title.length > 60 ? 30 : 38), lineHeight: 1.1 }}>
                    <EditableText value={spec.title} onChange={meta ? (v) => meta({ title: v }) : undefined} placeholder="Titel" multiline />
                  </div>
                  {(spec.subtitle || meta) && (
                    <Opt empty={!spec.subtitle} style={{ fontSize: pt(13), color: 'var(--doc-on-feature-soft)', marginTop: '1.2em', maxWidth: '34em' }}>
                      <EditableText value={spec.subtitle || ''} onChange={meta ? (v) => meta({ subtitle: v || undefined }) : undefined} placeholder="Undertitel" multiline />
                    </Opt>
                  )}
                  <div style={{ marginTop: '2.6em', marginBottom: '5em' }}>
                    <span className="mx-slide-pill" style={{ fontSize: pt(7) }}>
                      {letterDate()}
                    </span>
                  </div>
                  <div style={{ fontSize: pt(8), color: 'var(--doc-on-feature-muted)' }}>{AI_DISCLAIMER}</div>
                </div>
              </div>
            </div>
            <div className="mx-paper">
              <div className="mx-paper-body">
                <div className="mx-paper-running">
                  <DocLogo dark={false} em={1.3} />
                  <span style={{ marginLeft: 'auto' }}>{spec.title}</span>
                </div>
                {body}
                <div className="mx-paper-foot">{AI_DISCLAIMER}</div>
              </div>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
