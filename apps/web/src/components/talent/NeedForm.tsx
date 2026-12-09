'use client';

import { useActionState, useEffect, useState, useTransition, type FormEvent } from 'react';
import { useRouter } from 'next/navigation';
import {
  TALENT_COMPENSATIONS,
  TALENT_COMPENSATION_LABELS,
  TALENT_NEED_DESCRIPTION_MAX,
  TALENT_NEED_KINDS,
  TALENT_NEED_KIND_LABELS,
  TALENT_NEED_TAGS_MAX,
  TALENT_NEED_TITLE_MAX,
  TALENT_WORK_MODES,
  TALENT_WORK_MODE_LABELS,
  type CompetenceTagDef,
  type StudentTag
} from '@platform/shared';
import { createTalentNeedAction, updateTalentNeedAction, type TalentActionState } from '@/lib/actions/talent';
import { TagPicker } from './TagPicker';
import { Notice, btnGhost, btnPrimary, inputClass, labelClass } from './ui';

export interface NeedFormValues {
  id?: string;
  startup?: string;
  title?: string;
  kind?: string;
  description?: string;
  tags?: string[];
  scope?: string;
  starts_at?: string | null;
  ends_at?: string | null;
  compensation?: string;
  compensation_note?: string;
  location?: string;
  work_mode?: string;
  supervisor?: boolean;
  deadline?: string | null;
  anonymous?: boolean;
  status?: string;
}

interface Props {
  vocabulary: readonly CompetenceTagDef[];
  initial?: NeedFormValues;
  /** Staff väljer bolag; bolagsmedlemmen får sitt länkade bolag från sessionen. */
  startups?: Array<{ id: string; name: string }>;
  /** Vart sidan går efter spara (annars resultatets `path` = behovets sida). */
  afterPath?: string;
  /** Vem som fyller i: bolaget skickar till Movexum, Movexum lägger i sin egen granskningskö. */
  party?: 'company' | 'staff';
}

const initialState: TalentActionState = {};

/**
 * Formulär för ett behov (§ 54) — samma komponent för bolaget (Mitt bolag)
 * och Movexum (/talang). Bolaget sparar utkast eller skickar till
 * granskning; publicering görs av Movexum på behovets sida.
 *
 * Inskicket går genom `onSubmit` (preventDefault + egen transition): React
 * 19 nollställer annars formuläret när dess action är klar, även när den
 * svarar med ett valideringsfel — då försvann allt man skrivit, och i
 * redigeringsläget gick fälten tillbaka till de gamla värdena så att ett
 * andra klick på Spara skrev över ändringen. `action` står kvar på
 * formuläret för klick som sker innan sidan hunnit bli interaktiv: React
 * fångar dem och spelar upp dem genom `onSubmit` i stället för att
 * webbläsaren skickar formuläret som en GET med texten i adressfältet.
 */
export function NeedForm({ vocabulary, initial, startups, afterPath, party = 'company' }: Props) {
  const router = useRouter();
  const isEdit = Boolean(initial?.id);
  const [state, action, actionPending] = useActionState(isEdit ? updateTalentNeedAction : createTalentNeedAction, initialState);
  const [transitioning, startTransition] = useTransition();
  const [intent, setIntent] = useState<'submit' | 'draft' | 'save'>('save');
  const [tags, setTags] = useState<StudentTag[]>((initial?.tags ?? []).map((t) => ({ tag: t, level: 'contribute' })));
  // Klart = sparat och på väg till nästa sida. Knapparna förblir låsta tills
  // navigeringen är gjord, så ett andra klick aldrig skickar formuläret igen.
  const done = Boolean(state.ok);
  const pending = actionPending || transitioning;
  const busy = pending || done;

  useEffect(() => {
    if (!state.ok) return;
    const target = afterPath ?? state.path ?? '/talang';
    const receipt = state.receipt ? `${target.includes('?') ? '&' : '?'}kvitto=${state.receipt}` : '';
    router.push(`${target}${receipt}`);
  }, [state, router, afterPath]);

  function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (busy) return;
    const fd = new FormData(e.currentTarget);
    const submitter = (e.nativeEvent as SubmitEvent).submitter as HTMLButtonElement | null;
    const chosen = submitter?.value === 'submit' ? 'submit' : submitter?.value === 'draft' ? 'draft' : 'save';
    fd.set('intent', chosen);
    setIntent(chosen);
    startTransition(() => action(fd));
  }

  const canSubmitDraft = isEdit && party === 'company' && initial?.status === 'draft';
  const submitLabel = party === 'staff' ? 'Spara och lägg i granskningskön' : 'Skicka till Movexum för granskning';

  return (
    <form action={action} onSubmit={onSubmit} className="space-y-5" aria-busy={busy}>
      {isEdit ? <input type="hidden" name="need" value={initial!.id} /> : null}
      {startups && startups.length > 0 ? (
        <label className="block">
          <span className={labelClass}>Bolag</span>
          <select name="startup" defaultValue={initial?.startup ?? startups[0]!.id} className={inputClass} required>
            {startups.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </select>
        </label>
      ) : null}
      <div className="grid gap-4 sm:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
        <label className="block">
          <span className={labelClass}>Rubrik</span>
          <input name="title" required maxLength={TALENT_NEED_TITLE_MAX} defaultValue={initial?.title ?? ''} placeholder="T.ex. Exjobb: prediktion av energiförbrukning" className={inputClass} />
        </label>
        <label className="block">
          <span className={labelClass}>Typ av uppdrag</span>
          <select name="kind" defaultValue={initial?.kind ?? 'exjobb'} className={inputClass}>
            {TALENT_NEED_KINDS.map((k) => (
              <option key={k} value={k}>
                {TALENT_NEED_KIND_LABELS[k]}
              </option>
            ))}
          </select>
          <span className="mt-1 block text-[11px] text-foreground-subtle">
            Co-op-period = betald arbetsperiod i en Co-op-utbildning, t.ex. Högskolan i Gävles Co-op-program.
          </span>
        </label>
      </div>
      <label className="block">
        <span className={labelClass}>Beskrivning — vad studenten ska göra, vad ni erbjuder, vem som handleder</span>
        <textarea
          name="description"
          required
          rows={7}
          maxLength={TALENT_NEED_DESCRIPTION_MAX}
          defaultValue={initial?.description ?? ''}
          className={inputClass}
          placeholder="Skriv för studenten: bakgrund, uppgiften, vad hen lär sig och hur ni jobbar. Inga personuppgifter om andra."
        />
      </label>
      <div>
        <span className={labelClass}>Kompetens-hashtags (det matchningen bygger på)</span>
        <TagPicker vocabulary={vocabulary} value={tags} onChange={setTags} name="tags" max={TALENT_NEED_TAGS_MAX} />
      </div>
      <div className="grid gap-4 sm:grid-cols-2">
        <label className="block">
          <span className={labelClass}>Omfattning (valfritt)</span>
          <input name="scope" maxLength={160} defaultValue={initial?.scope ?? ''} placeholder="T.ex. 30 hp, 20 veckor · ca 50 %" className={inputClass} />
        </label>
        <label className="block">
          <span className={labelClass}>Ort</span>
          <input name="location" maxLength={120} defaultValue={initial?.location ?? ''} placeholder="Gävle" className={inputClass} />
        </label>
        <label className="block">
          <span className={labelClass}>Start (valfritt)</span>
          <input type="date" name="starts_at" defaultValue={initial?.starts_at ?? ''} className={inputClass} />
        </label>
        <label className="block">
          <span className={labelClass}>Slut (valfritt)</span>
          <input type="date" name="ends_at" defaultValue={initial?.ends_at ?? ''} className={inputClass} />
        </label>
        <label className="block">
          <span className={labelClass}>Sista ansökningsdag (valfritt)</span>
          <input type="date" name="deadline" defaultValue={initial?.deadline ?? ''} className={inputClass} />
        </label>
        <label className="block">
          <span className={labelClass}>Arbetssätt</span>
          <select name="work_mode" defaultValue={initial?.work_mode ?? 'hybrid'} className={inputClass}>
            {TALENT_WORK_MODES.map((m) => (
              <option key={m} value={m}>
                {TALENT_WORK_MODE_LABELS[m]}
              </option>
            ))}
          </select>
        </label>
        <label className="block">
          <span className={labelClass}>Ersättning</span>
          <select name="compensation" defaultValue={initial?.compensation ?? 'negotiable'} className={inputClass}>
            {TALENT_COMPENSATIONS.map((c) => (
              <option key={c} value={c}>
                {TALENT_COMPENSATION_LABELS[c]}
              </option>
            ))}
          </select>
        </label>
        <label className="block">
          <span className={labelClass}>Kommentar om ersättning (valfritt)</span>
          <input name="compensation_note" maxLength={200} defaultValue={initial?.compensation_note ?? ''} className={inputClass} />
        </label>
      </div>
      <div className="flex flex-wrap gap-5 text-sm text-foreground">
        <label className="inline-flex items-center gap-2">
          <input type="checkbox" name="supervisor" defaultChecked={initial?.supervisor ?? true} /> Handledare finns på bolaget
        </label>
        <label className="inline-flex items-center gap-2">
          <input type="checkbox" name="anonymous" defaultChecked={initial?.anonymous ?? false} /> Visa inte bolagets namn för studenter
        </label>
      </div>
      {state.error ? <Notice kind="error">{state.error}</Notice> : null}
      {state.warning ? <Notice kind="warning">{state.warning}</Notice> : null}
      <div className="flex flex-wrap gap-3">
        {isEdit ? (
          <>
            <button type="submit" name="intent" value="save" className={btnPrimary} disabled={busy}>
              {done ? 'Sparat' : pending && intent === 'save' ? 'Sparar…' : 'Spara ändringar'}
            </button>
            {canSubmitDraft ? (
              <button type="submit" name="intent" value="submit" className={btnGhost} disabled={busy}>
                {pending && intent === 'submit' ? 'Skickar…' : 'Spara och skicka till Movexum'}
              </button>
            ) : null}
          </>
        ) : (
          <>
            <button type="submit" name="intent" value="submit" className={btnPrimary} disabled={busy}>
              {done && intent === 'submit' ? 'Skickat' : pending && intent === 'submit' ? 'Skickar…' : submitLabel}
            </button>
            <button type="submit" name="intent" value="draft" className={btnGhost} disabled={busy}>
              {done && intent === 'draft' ? 'Sparat' : pending && intent === 'draft' ? 'Sparar…' : 'Spara som utkast'}
            </button>
          </>
        )}
      </div>
      <p className="sr-only" role="status" aria-live="polite">
        {done ? 'Sparat. Öppnar behovet.' : ''}
      </p>
      <p className="text-xs text-foreground-subtle">
        {party === 'staff' ? 'Behovet syns för studenter först när det publicerats på behovets sida.' : 'Movexum granskar texten innan den syns för studenter.'} Studenter ser bolagsnamn, rubrik, beskrivning, hashtags, period, ort och ersättning — aldrig
        era kontaktuppgifter förrän ni själva tar kontakt.
      </p>
    </form>
  );
}
