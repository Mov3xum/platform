'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import {
  STUDENT_LEVELS,
  STUDENT_LEVEL_LABELS,
  STUDENT_SUMMARY_MAX,
  STUDENT_TAGS_MAX,
  TALENT_NEED_KINDS,
  TALENT_NEED_KIND_HINTS,
  TALENT_NEED_KIND_LABELS,
  studentProfileChecklist,
  type CompetenceTagDef,
  type StudentChecklistItem,
  type StudentTag,
  type TalentNeedKind
} from '@platform/shared';
import { CheckDialog } from './CheckDialog';
import { TagPicker } from './TagPicker';

export interface StudentFormValues {
  first_name?: string;
  last_name?: string;
  email?: string;
  university?: string;
  program?: string;
  level?: string;
  graduation_year?: number | null;
  tags?: StudentTag[];
  seeking?: TalentNeedKind[];
  available_from?: string | null;
  location?: string;
  remote_ok?: boolean;
  summary?: string;
  linkedin_url?: string;
  searchable?: boolean;
}

interface Props {
  tenantSlug: string;
  tenantName: string;
  vocabulary: readonly CompetenceTagDef[];
  mode: 'register' | 'edit';
  initial?: StudentFormValues;
  /** Hashtags som publicerade uppdrag efterfrågar — visas som förslag. */
  suggestedTags?: readonly string[];
}

/**
 * Studentens profil (§ 54): registrering (med samtyckesgrind) och
 * redigering. Skickar JSON till den publika routen; servern validerar om
 * allt. Bolagen ser profilen ANONYMT (lärosäte, program, hashtags, vad du
 * söker) tills du själv söker eller tackar ja — namn och e-post visas aldrig
 * innan dess.
 */
export function StudentProfileForm({ tenantSlug, tenantName, vocabulary, mode, initial, suggestedTags }: Props) {
  const router = useRouter();
  const [tags, setTags] = useState<StudentTag[]>(initial?.tags ?? []);
  const [seeking, setSeeking] = useState<TalentNeedKind[]>(initial?.seeking ?? ['exjobb']);
  const [consent, setConsent] = useState(false);
  const [state, setState] = useState<{ pending?: boolean; error?: string; notice?: string }>({});
  // Rutan före inskick (§ 54.6): profilen som väntar på bekräftelse + vad som är ifyllt.
  const [check, setCheck] = useState<{ profile: Record<string, unknown>; items: StudentChecklistItem[] } | null>(null);

  function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const fd = new FormData(e.currentTarget);
    const profile: Record<string, unknown> = {
      first_name: fd.get('first_name'),
      last_name: fd.get('last_name'),
      email: fd.get('email'),
      university: fd.get('university'),
      program: fd.get('program'),
      level: fd.get('level'),
      graduation_year: fd.get('graduation_year'),
      tags,
      seeking,
      available_from: fd.get('available_from'),
      location: fd.get('location'),
      remote_ok: fd.get('remote_ok') === 'on',
      summary: fd.get('summary'),
      linkedin_url: fd.get('linkedin_url'),
      searchable: fd.get('searchable') === 'on'
    };
    const items = studentProfileChecklist(profile);
    // Ny profil: visa alltid rutan. Redigering: bara när något saknas.
    if (mode === 'register' || items.some((i) => !i.done)) {
      setState({});
      setCheck({ profile, items });
      return;
    }
    void send(profile);
  }

  async function send(profile: Record<string, unknown>) {
    setState({ pending: true });
    try {
      const url = mode === 'register' ? `/api/public/s/${encodeURIComponent(tenantSlug)}/register` : `/api/public/s/${encodeURIComponent(tenantSlug)}/profile`;
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(mode === 'register' ? { ...profile, consent } : { action: 'update', profile })
      });
      const data = (await res.json().catch(() => ({}))) as { error?: string; notice?: string };
      setCheck(null);
      if (!res.ok) {
        setState({ error: data.error ?? 'Något gick fel. Försök igen.' });
        return;
      }
      if (mode === 'register') setState({ notice: data.notice ?? 'Kolla din e-post.' });
      else {
        setState({ notice: 'Profilen är sparad.' });
        router.refresh();
      }
    } catch {
      setCheck(null);
      setState({ error: 'Kunde inte nå servern. Försök igen.' });
    }
  }

  if (state.notice && mode === 'register') {
    return (
      <div className="mx-qchoice is-selected" style={{ cursor: 'default' }}>
        <strong>Nästan klart!</strong>
        <p style={{ margin: '6px 0 0' }}>{state.notice}</p>
      </div>
    );
  }

  const toggleKind = (k: TalentNeedKind) => setSeeking((cur) => (cur.includes(k) ? cur.filter((x) => x !== k) : [...cur, k]));

  return (
    <form onSubmit={submit} className="mx-form" style={{ display: 'grid', gap: 18 }}>
      <div style={{ display: 'grid', gap: 12, gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))' }}>
        <label className="mx-label">
          Förnamn
          <input name="first_name" required maxLength={80} defaultValue={initial?.first_name ?? ''} className="mx-input" />
        </label>
        <label className="mx-label">
          Efternamn
          <input name="last_name" maxLength={80} defaultValue={initial?.last_name ?? ''} className="mx-input" />
        </label>
      </div>
      <label className="mx-label">
        E-post {mode === 'edit' ? '(kan inte ändras — det är din inloggning)' : ''}
        <input name="email" type="email" required readOnly={mode === 'edit'} defaultValue={initial?.email ?? ''} className="mx-input" />
      </label>
      <div style={{ display: 'grid', gap: 12, gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))' }}>
        <label className="mx-label">
          Lärosäte
          <input name="university" required maxLength={120} defaultValue={initial?.university ?? ''} placeholder="Högskolan i Gävle" className="mx-input" />
        </label>
        <label className="mx-label">
          Program / inriktning
          <input name="program" maxLength={160} defaultValue={initial?.program ?? ''} placeholder="Datavetenskap" className="mx-input" />
        </label>
        <label className="mx-label">
          Nivå
          <select name="level" defaultValue={initial?.level ?? 'kandidat'} className="mx-input">
            {STUDENT_LEVELS.map((l) => (
              <option key={l} value={l}>
                {STUDENT_LEVEL_LABELS[l]}
              </option>
            ))}
          </select>
        </label>
        <label className="mx-label">
          Beräknad examen (år)
          <input name="graduation_year" type="number" min={2000} max={2100} defaultValue={initial?.graduation_year ?? ''} className="mx-input" />
        </label>
      </div>
      <div>
        <span className="mx-label">Vad söker du? (välj en eller flera)</span>
        <div className="mx-qchoices" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))' }}>
          {TALENT_NEED_KINDS.map((k) => (
            <button key={k} type="button" className={`mx-qchoice${seeking.includes(k) ? ' is-selected' : ''}`} onClick={() => toggleKind(k)} aria-pressed={seeking.includes(k)}>
              <span style={{ textAlign: 'left' }}>
                <strong style={{ display: 'block', fontWeight: 600 }}>{TALENT_NEED_KIND_LABELS[k]}</strong>
                <span style={{ fontSize: 12, opacity: 0.8 }}>{TALENT_NEED_KIND_HINTS[k]}</span>
              </span>
            </button>
          ))}
        </div>
      </div>
      <div>
        <span className="mx-label">Dina kunskaper och intressen (hashtags)</span>
        <p style={{ margin: '0 0 10px', fontSize: 14, lineHeight: 1.5, color: 'var(--mx-muted)' }}>
          En hashtag är ett kort nyckelord för något du kan eller vill jobba med: ett ämne från utbildningen, ett verktyg eller en arbetsuppgift — till exempel
          #marknadsföring, #python, #bokföring, #cad eller #hållbarhet. Du behöver inte vara expert; du anger själv hur mycket du kan. Bolagen sätter samma slags
          hashtags på sina uppdrag, och det är dem ni matchas på. Välj tre till åtta som stämmer bäst. Skriv aldrig personuppgifter.
        </p>
        <TagPicker vocabulary={vocabulary} value={tags} onChange={setTags} withLevels variant="student" suggested={suggestedTags} max={STUDENT_TAGS_MAX} />
      </div>
      <div style={{ display: 'grid', gap: 12, gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))' }}>
        <label className="mx-label">
          Tillgänglig från
          <input name="available_from" type="date" defaultValue={initial?.available_from ?? ''} className="mx-input" />
        </label>
        <label className="mx-label">
          Ort
          <input name="location" maxLength={120} defaultValue={initial?.location ?? ''} placeholder="Gävle" className="mx-input" />
        </label>
      </div>
      <label style={{ display: 'flex', gap: 8, alignItems: 'center', fontSize: 14, color: 'var(--mx-ink)' }}>
        <input name="remote_ok" type="checkbox" defaultChecked={initial?.remote_ok ?? true} /> Jag kan jobba på distans
      </label>
      <label className="mx-label">
        Om mig — vad du vill göra och vad du är bra på (inga personnummer eller uppgifter om andra)
        <textarea name="summary" rows={5} maxLength={STUDENT_SUMMARY_MAX} defaultValue={initial?.summary ?? ''} className="mx-textarea" />
      </label>
      <label className="mx-label">
        LinkedIn (valfritt, https-länk)
        <input name="linkedin_url" type="url" maxLength={300} defaultValue={initial?.linkedin_url ?? ''} placeholder="https://www.linkedin.com/in/…" className="mx-input" />
      </label>
      <label style={{ display: 'flex', gap: 8, alignItems: 'flex-start', fontSize: 14, lineHeight: 1.5, color: 'var(--mx-ink)' }}>
        <input name="searchable" type="checkbox" defaultChecked={initial?.searchable ?? true} style={{ marginTop: 4 }} />
        <span>
          Visa mig på studenttorget: bolagen i {tenantName}s inkubator får se min profil <strong>anonymt</strong> (utan namn och kontaktuppgifter) och kan föreslå
          uppdrag.
          Avstår du kan du fortfarande söka publicerade behov själv.
        </span>
      </label>
      {mode === 'register' ? (
        <label style={{ display: 'flex', gap: 8, alignItems: 'flex-start', fontSize: 14, lineHeight: 1.5, color: 'var(--mx-ink)' }}>
          <input type="checkbox" checked={consent} onChange={(e) => setConsent(e.target.checked)} style={{ marginTop: 4 }} required />
          <span>
            Jag godkänner att {tenantName} sparar uppgifterna ovan i ett år för att matcha mig mot bolag i inkubatorn. Uppgifterna hanteras inom EU, delas aldrig med
            andra än de bolag jag själv väljer att ha kontakt med, och jag kan när som helst ändra, pausa eller ta bort min profil.
          </span>
        </label>
      ) : null}
      {state.error ? (
        <p className="mx-t-sm" style={{ color: 'var(--movexum-morkorange)', margin: 0 }}>
          {state.error}
        </p>
      ) : null}
      {state.notice ? (
        <p className="mx-t-sm" style={{ color: 'var(--movexum-morkgron)', margin: 0 }}>
          {state.notice}
        </p>
      ) : null}
      <div>
        <button type="submit" className="mx-btn mx-primary mx-lg" disabled={state.pending || (mode === 'register' && !consent)}>
          {state.pending ? 'Sparar…' : mode === 'register' ? 'Skapa min profil' : 'Spara profilen'}
        </button>
      </div>
      <CheckDialog
        open={Boolean(check)}
        title={mode === 'register' ? 'Stämmer allt innan du skapar profilen?' : 'Spara profilen?'}
        intro={
          mode === 'register'
            ? 'En fylligare profil gör det lättare för bolagen att hitta dig. När du skapar profilen mejlar vi en länk som bekräftar din e-post.'
            : 'En fylligare profil gör det lättare för bolagen att hitta dig.'
        }
        items={check?.items ?? []}
        confirmLabel={mode === 'register' ? 'Skapa min profil' : 'Spara profilen'}
        pending={state.pending}
        onConfirm={() => check && void send(check.profile)}
        onClose={() => setCheck(null)}
      />
    </form>
  );
}
