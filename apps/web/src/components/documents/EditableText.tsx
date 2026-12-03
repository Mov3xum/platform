'use client';

import { useEffect, useLayoutEffect, useRef, type KeyboardEvent } from 'react';

// Redigerbar text i dokumentpanelen (§ 64). Ren text — aldrig HTML: innehållet
// sätts med textContent och läses med innerText, så det användaren skriver
// eller klistrar in kan inte bli markup. Elementet är okontrollerat medan man
// står i det (markören flyttas aldrig av en omritning); utifrån kommande
// värden (ångra, ny version) skrivs in när fältet inte har fokus.

interface Props {
  value: string;
  onChange?: (value: string) => void;
  readOnly?: boolean;
  placeholder?: string;
  /** Tillåt radbrytning (Enter). Annars lämnar Enter fältet. */
  multiline?: boolean;
  /** Visas som inline-block (värden i en rad). */
  inline?: boolean;
  className?: string;
  ariaLabel?: string;
  onEnter?: () => void;
  /** Backsteg i ett redan tomt fält (ta bort raden). */
  onBackspaceEmpty?: () => void;
  autoFocus?: boolean;
}

let plainTextSupport: boolean | null = null;
function supportsPlainText(): boolean {
  if (plainTextSupport === null) {
    const probe = document.createElement('div');
    probe.setAttribute('contenteditable', 'plaintext-only');
    plainTextSupport = probe.contentEditable === 'plaintext-only';
  }
  return plainTextSupport;
}

function read(el: HTMLElement, multiline: boolean): string {
  const text = el.innerText.replace(/ /g, ' ').replace(/\r/g, '');
  return multiline ? text.replace(/\n+$/, '') : text.replace(/\s*\n\s*/g, ' ');
}

export function EditableText({
  value,
  onChange,
  readOnly,
  placeholder,
  multiline = false,
  inline = false,
  className = '',
  ariaLabel,
  onEnter,
  onBackspaceEmpty,
  autoFocus
}: Props) {
  const ref = useRef<HTMLDivElement>(null);
  const editable = !readOnly && !!onChange;

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (document.activeElement === el) return;
    if (el.textContent !== value) el.textContent = value;
  }, [value]);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.contentEditable = editable ? (supportsPlainText() ? 'plaintext-only' : 'true') : 'false';
    if (editable && autoFocus) {
      el.focus();
      const sel = window.getSelection();
      if (sel) {
        sel.selectAllChildren(el);
        sel.collapseToEnd();
      }
    }
  }, [editable, autoFocus]);

  if (!editable) {
    return (
      <div className={className} data-inline={inline ? 'true' : undefined} style={{ whiteSpace: 'pre-wrap' }}>
        {value}
      </div>
    );
  }

  function onKeyDown(e: KeyboardEvent<HTMLDivElement>) {
    const el = ref.current;
    if (!el) return;
    if (e.key === 'Enter' && !e.shiftKey && !multiline) {
      e.preventDefault();
      if (onEnter) onEnter();
      else el.blur();
      return;
    }
    if (e.key === 'Escape') {
      el.blur();
      return;
    }
    if (e.key === 'Backspace' && onBackspaceEmpty && read(el, multiline) === '') {
      e.preventDefault();
      onBackspaceEmpty();
    }
  }

  return (
    <div
      ref={ref}
      role="textbox"
      aria-label={ariaLabel || placeholder}
      aria-multiline={multiline}
      tabIndex={0}
      spellCheck
      suppressContentEditableWarning
      data-placeholder={placeholder}
      data-inline={inline ? 'true' : undefined}
      className={`mx-doc-edit ${className}`}
      onInput={(e) => onChange?.(read(e.currentTarget, multiline))}
      onKeyDown={onKeyDown}
      onPaste={(e) => {
        // Bara ren text — även i webbläsare utan plaintext-only.
        e.preventDefault();
        const text = e.clipboardData.getData('text/plain');
        const clean = multiline ? text : text.replace(/\s*\n\s*/g, ' ');
        document.execCommand('insertText', false, clean);
      }}
      // Släppt innehåll (dra-och-släpp) kan bära HTML — ta bara emot text.
      onDrop={(e) => {
        e.preventDefault();
        const text = e.dataTransfer.getData('text/plain');
        if (!text) return;
        e.currentTarget.focus();
        document.execCommand('insertText', false, multiline ? text : text.replace(/\s*\n\s*/g, ' '));
      }}
      onBlur={(e) => {
        // Städa bort ev. kvarlämnad markup och visa det sparade värdet.
        const el = e.currentTarget;
        const text = read(el, multiline);
        if (el.textContent !== text) el.textContent = text;
      }}
    />
  );
}

/**
 * Omslag för ett VALFRITT fält. Tomt fält tar ingen plats och visas inte
 * förrän man pekar på bilden/avsnittet eller ställer sig i det — dokumentet
 * ser då ut som den färdiga filen, men allt går ändå att fylla i.
 */
export function Opt({
  empty,
  className = '',
  style,
  children
}: {
  empty: boolean;
  className?: string;
  style?: React.CSSProperties;
  children: React.ReactNode;
}) {
  return (
    <div className={`mx-doc-opt ${className}`} data-empty={empty ? 'true' : undefined} style={style}>
      {children}
    </div>
  );
}
