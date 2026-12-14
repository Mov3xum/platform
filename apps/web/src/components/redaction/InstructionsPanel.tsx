'use client';

import { useEffect, useRef, useState, type MutableRefObject } from 'react';
import {
  REDACTION_INSTRUCTIONS_MAX_CHARS,
  REDACTION_INSTRUCTION_EXAMPLES,
  cleanRedactionInstructions,
  withInstructionExample
} from '@platform/shared';
import { Icon } from '@/components/proto';
import { Notice, SidePanel, apiJson, btnGhost, btnPrimary, inputClass } from './ui';

/**
 * Handläggarens instruktioner till AI:n (CLAUDE.md § 71.11): vilka sorters
 * uppgifter som ska föreslås i just det här ärendet — även sådana som inte
 * står rakt ut. Instruktionerna sparas på ärendet och följer med varje omgång
 * AI-förslag och varje fråga till assistenten. De maskar ingenting: du
 * godkänner fortfarande varje förslag.
 */

/** Egen standardtext per webbläsare — bekvämlighet, ingen datakälla. */
const STANDARD_KEY = 'movexum-mask-instructions';

export function InstructionsPanel({
  apiBase,
  initial,
  disabled,
  hasSuggestions,
  saveRef,
  onSaved
}: {
  apiBase: string;
  initial: string;
  /** Den maskade filen skapas just nu. */
  disabled: boolean;
  /** Det finns redan förslag i ärendet — de ändras inte av nya instruktioner. */
  hasSuggestions: boolean;
  /** Editorn sparar osparade instruktioner innan förslag hämtas eller en fråga ställs. */
  saveRef: MutableRefObject<(() => Promise<boolean>) | null>;
  onSaved: (text: string) => void;
}) {
  const [saved, setSaved] = useState(initial);
  const [text, setText] = useState(initial);
  const [editing, setEditing] = useState(false);
  const [showExamples, setShowExamples] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [standard, setStandard] = useState('');
  const areaRef = useRef<HTMLTextAreaElement>(null);
  const dirty = cleanRedactionInstructions(text).text !== saved;

  useEffect(() => {
    try {
      setStandard(cleanRedactionInstructions(window.localStorage.getItem(STANDARD_KEY) ?? '').text);
    } catch {
      // localStorage kan vara avstängt — då finns ingen egen standard.
    }
  }, []);

  async function save(): Promise<boolean> {
    setError(null);
    setNote(null);
    setBusy(true);
    const res = await apiJson<{ instructions: string; truncated: boolean }>(`${apiBase}/instructions`, 'PUT', { text });
    setBusy(false);
    if (!res.ok) {
      setError(res.error);
      return false;
    }
    const next = res.data.instructions ?? '';
    setSaved(next);
    setText(next);
    setEditing(false);
    setShowExamples(false);
    onSaved(next);
    setNote(
      next
        ? `Sparat${res.data.truncated ? ' (texten var lång och har kapats)' : ''}. ${
            hasSuggestions
              ? 'Välj Hämta förslag igen så gäller instruktionerna förslagen. Det som redan är maskat, föreslaget eller avvisat kommer inte tillbaka.'
              : 'Instruktionerna gäller nästa gång du hämtar förslag eller frågar assistenten.'
          }`
        : 'Instruktionerna är borttagna.'
    );
    return true;
  }

  // Editorn anropar den här innan text skickas till AI:n, så att det som står
  // i rutan är det som gäller.
  const saveLatest = useRef(save);
  saveLatest.current = save;
  useEffect(() => {
    saveRef.current = async () => (dirty ? saveLatest.current() : true);
    return () => {
      saveRef.current = null;
    };
  }, [dirty, saveRef]);

  function startEditing() {
    setEditing(true);
    setNote(null);
    requestAnimationFrame(() => areaRef.current?.focus());
  }

  function addExample(example: string) {
    setText((prev) => withInstructionExample(prev, example).slice(0, REDACTION_INSTRUCTIONS_MAX_CHARS));
    setEditing(true);
  }

  function saveStandard() {
    const clean = cleanRedactionInstructions(text).text;
    try {
      window.localStorage.setItem(STANDARD_KEY, clean);
      setStandard(clean);
      setNote('Sparat som din standard i den här webbläsaren. Den går att hämta i andra ärenden.');
    } catch {
      setError('Webbläsaren tillåter inte att standarden sparas.');
    }
  }

  const open = editing || dirty;

  return (
    <SidePanel title="Instruktioner till AI:n">
      <p className="text-xs text-foreground-muted">
        Skriv vad AI:n ska leta efter i det här ärendet. Förslagen och assistenten följer det. Det får gälla uppgifter som inte
        står rakt ut, till exempel en kund som går att känna igen fast namnet inte nämns.
      </p>

      {!open && saved && (
        <div className="mt-3 rounded-xl border border-default p-2">
          <p className="line-clamp-5 whitespace-pre-line text-xs text-foreground">{saved}</p>
          <button type="button" className="mt-1 text-xs font-semibold text-link hover:underline" disabled={disabled} onClick={startEditing}>
            Ändra
          </button>
        </div>
      )}

      {!open && !saved && (
        <div className="mt-3 flex flex-wrap gap-2">
          <button type="button" className={btnGhost} disabled={disabled} onClick={startEditing}>
            <Icon name="pencil" size={12} /> Skriv instruktioner
          </button>
          {standard && (
            <button
              type="button"
              className={btnGhost}
              disabled={disabled}
              onClick={() => {
                setText(standard);
                setEditing(true);
              }}
            >
              Hämta min standard
            </button>
          )}
        </div>
      )}

      {open && (
        <div className="mt-3">
          <textarea
            ref={areaRef}
            value={text}
            onChange={(e) => setText(e.target.value)}
            rows={7}
            maxLength={REDACTION_INSTRUCTIONS_MAX_CHARS}
            disabled={disabled || busy}
            placeholder={'En instruktion per rad, till exempel:\nFöreslå alla timpriser och rabatter.\nFöreslå kunder som går att känna igen på bransch och ort.'}
            className={inputClass}
            aria-label="Instruktioner till AI:n"
          />
          <p className="mx-tnum mt-1 text-[11px] text-foreground-subtle">
            {text.length.toLocaleString('sv-SE')} av {REDACTION_INSTRUCTIONS_MAX_CHARS.toLocaleString('sv-SE')} tecken
          </p>

          <div className="mt-2 flex flex-wrap gap-2">
            <button type="button" className={btnPrimary} disabled={disabled || busy || !dirty} onClick={() => void save()}>
              {busy ? 'Sparar…' : 'Spara'}
            </button>
            <button
              type="button"
              className={btnGhost}
              disabled={busy}
              onClick={() => {
                setText(saved);
                setEditing(false);
                setShowExamples(false);
                setError(null);
              }}
            >
              Avbryt
            </button>
            <button type="button" className={btnGhost} disabled={busy} aria-expanded={showExamples} onClick={() => setShowExamples((v) => !v)}>
              Exempel
            </button>
          </div>

          {showExamples && (
            <ul className="mt-2 space-y-1">
              {REDACTION_INSTRUCTION_EXAMPLES.map((ex) => {
                const used = text.includes(ex.text);
                return (
                  <li key={ex.label}>
                    <button
                      type="button"
                      className="w-full rounded-xl border border-default px-2 py-1.5 text-left text-xs hover:bg-canvas-muted disabled:opacity-60"
                      disabled={used || busy}
                      onClick={() => addExample(ex.text)}
                    >
                      <span className="font-semibold text-foreground">
                        {ex.label}
                        {used ? ' · tillagd' : ''}
                      </span>
                      <span className="block text-foreground-muted">{ex.text}</span>
                    </button>
                  </li>
                );
              })}
            </ul>
          )}

          <p className="mt-2 flex flex-wrap gap-x-3 gap-y-1 text-xs">
            {text.trim() && cleanRedactionInstructions(text).text !== standard && (
              <button type="button" className="text-link hover:underline" onClick={saveStandard}>
                Spara som min standard
              </button>
            )}
            {standard && cleanRedactionInstructions(text).text !== standard && (
              <button
                type="button"
                className="text-link hover:underline"
                onClick={() => {
                  if (!text.trim() || window.confirm('Ersätta texten i rutan med din standard?')) setText(standard);
                }}
              >
                Hämta min standard
              </button>
            )}
          </p>
        </div>
      )}

      {note && <p className="mt-2 text-xs text-movexum-gron">{note}</p>}
      {error && (
        <div className="mt-2">
          <Notice kind="error">{error}</Notice>
        </div>
      )}

      <p className="mt-2 text-[11px] text-foreground-subtle">
        Skriv inga personuppgifter. Texten skickas till Mistral (EU) när du hämtar förslag eller frågar assistenten. Du godkänner
        fortfarande varje förslag själv.
      </p>
    </SidePanel>
  );
}
