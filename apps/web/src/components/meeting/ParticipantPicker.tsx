'use client';

import { useId, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import {
  MAX_MEETING_PARTICIPANTS,
  MAX_MEETING_PARTICIPANT_NAME,
  addMeetingParticipants,
  removeMeetingParticipant,
  suggestMeetingPeople,
  type MeetingPersonOption
} from '@platform/shared';
import { Icon } from '@/components/proto/Icon';

/**
 * Mötets deltagarfält (CLAUDE.md § 34.6). Deltagarna är NAMN: man väljer bland
 * plattformens användare eller skriver ett namn för någon som saknar konto.
 * Ett val lägger användarens visningsnamn i listan — inget användar-id sparas.
 *
 * Tangenter: pil upp/ned i förslagen, Enter väljer (eller lägger till det
 * skrivna namnet), komma avslutar ett namn, backsteg i tomt fält tar bort det
 * sista, Esc stänger förslagen.
 */

interface Props {
  value: string[];
  onChange: (next: string[]) => void;
  /** Plattformens användare (tom lista ⇒ fältet fungerar som ren fritext). */
  people: MeetingPersonOption[];
  /** Den inloggade — föreslås först. */
  meId?: string;
  /** Mötets bolag: dess medlemmar föreslås före personalen. */
  startupId?: string;
  /** Bolagsnamn per id, för raden under en bolagsmedlems namn. */
  startupNames?: ReadonlyMap<string, string>;
  placeholder?: string;
  ariaLabel?: string;
  compact?: boolean;
}

const INVALID_NAME_HINT = 'Skriv bara namn — inte e-postadresser eller nummer.';

export function ParticipantPicker({
  value,
  onChange,
  people,
  meId,
  startupId,
  startupNames,
  placeholder,
  ariaLabel = 'Deltagare',
  compact = false
}: Props) {
  const [text, setText] = useState('');
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(-1);
  const [hint, setHint] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const listId = useId();
  const full = value.length >= MAX_MEETING_PARTICIPANTS;

  const suggestions = useMemo(
    () =>
      open && !full
        ? suggestMeetingPeople(people, { query: text, selected: value, startupId, meId, limit: 8 })
        : [],
    [open, full, people, text, value, startupId, meId]
  );

  // Det skrivna namnet som eget val — för den som inte har konto i plattformen.
  const typed = text.trim();
  const typedAsName = useMemo(() => {
    if (!typed || full) return '';
    const added = addMeetingParticipants([], typed);
    if (added.length !== 1) return '';
    const name = added[0]!;
    const key = name.toLowerCase();
    if (value.some((n) => n.toLowerCase() === key)) return '';
    if (suggestions.some((p) => p.name.toLowerCase() === key)) return '';
    return name;
  }, [typed, full, value, suggestions]);

  const optionCount = suggestions.length + (typedAsName ? 1 : 0);
  const showList = open && optionCount > 0;

  function add(names: unknown): boolean {
    const next = addMeetingParticipants(value, names);
    if (next === value) return false;
    onChange(next);
    return true;
  }

  /** Lägger till det som står i fältet. `false` = texten gick inte att använda. */
  function commitTyped(): boolean {
    if (!typed) return true;
    const key = typed.toLowerCase();
    if (value.some((n) => n.toLowerCase() === key)) {
      setText('');
      return true;
    }
    if (add(typed)) {
      setText('');
      setHint(null);
      return true;
    }
    setHint(full ? null : INVALID_NAME_HINT);
    return false;
  }

  function pick(person: MeetingPersonOption) {
    add(person.name);
    setText('');
    setActive(-1);
    setHint(null);
    inputRef.current?.focus();
  }

  function onInput(raw: string) {
    setHint(null);
    setActive(-1);
    setOpen(true);
    // Komma, semikolon eller radbrytning avslutar ett namn (även vid inklistring).
    if (/[,;\n]/.test(raw)) {
      const parts = raw.split(/[,;\n]/);
      const rest = parts.pop() ?? '';
      add(parts);
      setText(rest.trimStart());
      return;
    }
    setText(raw.trimStart());
  }

  function onKeyDown(e: KeyboardEvent<HTMLInputElement>) {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      if (!open) setOpen(true);
      else if (optionCount > 0) setActive((i) => (i + 1) % optionCount);
      return;
    }
    if (e.key === 'ArrowUp') {
      if (!showList) return;
      e.preventDefault();
      setActive((i) => (i <= 0 ? optionCount - 1 : i - 1));
      return;
    }
    if (e.key === 'Enter') {
      e.preventDefault();
      const person = active >= 0 ? suggestions[active] : undefined;
      if (person) pick(person);
      else commitTyped();
      setActive(-1);
      return;
    }
    if (e.key === 'Backspace' && !text && value.length > 0) {
      e.preventDefault();
      onChange(value.slice(0, -1));
      return;
    }
    if (e.key === 'Escape' && open) {
      e.stopPropagation();
      setOpen(false);
      setActive(-1);
    }
  }

  function groupLabel(person: MeetingPersonOption): string {
    if (meId && person.id === meId) return 'Du';
    if (person.group === 'staff') return 'Personal';
    if (person.group === 'startup') {
      const names = person.startupIds
        .map((id) => startupNames?.get(id))
        .filter((n): n is string => Boolean(n));
      return names.length > 0 ? names.slice(0, 2).join(', ') : 'Bolagsmedlem';
    }
    return 'Användare';
  }

  const textSize = compact ? 'text-[13.5px]' : 'text-[14px]';

  return (
    <div className="relative flex flex-col gap-1.5">
      <div
        className="flex flex-wrap items-center gap-1.5 rounded-xl border border-default bg-canvas px-2 py-1.5 focus-within:border-strong focus-within:ring-2 focus-within:ring-movexum-pastell-lila dark:focus-within:ring-movexum-morklila"
        onClick={() => inputRef.current?.focus()}
      >
        {value.map((name) => (
          <span
            key={name}
            className="inline-flex max-w-full items-center gap-1 rounded-full bg-canvas-muted py-0.5 pl-2.5 pr-1 text-[12.5px] text-foreground"
          >
            <span className="truncate">{name}</span>
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onChange(removeMeetingParticipant(value, name));
                inputRef.current?.focus();
              }}
              className="inline-flex h-5 w-5 flex-none items-center justify-center rounded-full text-foreground-subtle transition hover:bg-canvas hover:text-foreground"
              aria-label={`Ta bort ${name}`}
              title={`Ta bort ${name}`}
            >
              <Icon name="x" size={10} />
            </button>
          </span>
        ))}
        <input
          ref={inputRef}
          type="text"
          role="combobox"
          aria-label={ariaLabel}
          aria-expanded={showList}
          aria-controls={listId}
          aria-autocomplete="list"
          aria-activedescendant={showList && active >= 0 ? `${listId}-${active}` : undefined}
          autoComplete="off"
          value={text}
          disabled={full}
          maxLength={MAX_MEETING_PARTICIPANT_NAME * 4}
          onChange={(e) => onInput(e.target.value)}
          onFocus={() => setOpen(true)}
          onBlur={() => {
            commitTyped();
            setOpen(false);
            setActive(-1);
          }}
          onKeyDown={onKeyDown}
          placeholder={
            full
              ? `Högst ${MAX_MEETING_PARTICIPANTS} deltagare`
              : value.length === 0
                ? placeholder
                : 'Lägg till fler'
          }
          className={`min-w-[9rem] flex-1 bg-transparent px-1 py-0.5 ${textSize} text-foreground placeholder:text-foreground-subtle focus:outline-none disabled:cursor-not-allowed`}
        />
      </div>

      {showList && (
        <ul
          id={listId}
          role="listbox"
          aria-label="Förslag på deltagare"
          className="absolute left-0 right-0 top-full z-20 mt-1 max-h-60 overflow-y-auto rounded-xl border border-default bg-surface-elevated py-1 shadow-lg shadow-movexum-svart/10"
        >
          {suggestions.map((person, i) => (
            <li
              key={person.id}
              id={`${listId}-${i}`}
              role="option"
              aria-selected={active === i}
              // mousedown får inte flytta fokus — då hinner fältet tappa det
              // (och spara det skrivna som namn) innan klicket landar.
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => pick(person)}
              onMouseEnter={() => setActive(i)}
              className={`flex cursor-pointer items-center justify-between gap-3 px-3 py-1.5 ${
                active === i ? 'bg-canvas-muted' : ''
              }`}
            >
              <span className="truncate text-[13.5px] text-foreground">{person.name}</span>
              <span className="flex-none text-[11.5px] text-foreground-subtle">{groupLabel(person)}</span>
            </li>
          ))}
          {typedAsName && (
            <li
              id={`${listId}-${suggestions.length}`}
              role="option"
              aria-selected={active === suggestions.length}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => {
                commitTyped();
                inputRef.current?.focus();
              }}
              onMouseEnter={() => setActive(suggestions.length)}
              className={`flex cursor-pointer items-center gap-2 px-3 py-1.5 text-[13px] text-foreground-muted ${
                suggestions.length > 0 ? 'border-t border-default' : ''
              } ${active === suggestions.length ? 'bg-canvas-muted' : ''}`}
            >
              <Icon name="plus" size={12} />
              <span className="truncate">
                Lägg till <span className="font-medium text-foreground">{typedAsName}</span>
              </span>
            </li>
          )}
        </ul>
      )}

      {hint && (
        <span className="text-[11.5px] text-movexum-morkorange dark:text-movexum-orange" role="status">
          {hint}
        </span>
      )}
    </div>
  );
}
