'use client';

// Släppyta för filer som dras in från datorn. Lägg den runt ett filfält
// (synligt eller dolt) så blir hela ytan en plats att släppa på:
//
//   <FileDropZone>
//     <input type="file" accept=".pdf" onChange={…} />
//   </FileDropZone>
//
// En släppt fil läggs i filfältet och fältets `change` avfyras — det som
// händer är alltså exakt detsamma som när filen väljs med filväljaren
// (samma `onChange`, samma `ref.current.files`, samma formulärdata). Ytor
// som inte har något filfält tar emot filerna med `onFiles`.
//
// Format (`accept`) och antal (`multiple`) läses från filfältet om de inte
// anges. Filtret är en hjälp till användaren — servern validerar alltid.

import { useEffect, useRef, useState, type DragEvent, type ReactNode, type RefObject } from 'react';
import { Icon } from '@/components/proto/Icon';
import { useFileDragActive } from '@/components/FileDropGuard';
import { dragHasFiles, dropMessage, selectDroppedFiles } from '@/lib/file-drop';

export interface FileDropZoneProps {
  children: ReactNode;
  /** Ta emot filerna själv i stället för att lägga dem i ytans filfält. */
  onFiles?: (files: File[]) => void;
  /** Filfältet som ska få filerna. Utelämnat: första filfältet i ytan. */
  inputRef?: RefObject<HTMLInputElement | null>;
  accept?: string;
  multiple?: boolean;
  /**
   * Ta emot beskedet om filer som inte togs med (fel format, för många) och
   * visa det själv — t.ex. bland sidans övriga meddelanden. `null` när allt
   * togs emot. Utelämnat: ytan visar beskedet under sitt innehåll.
   */
  onMessage?: (message: string | null) => void;
  /** Tak för antal filer per släpp (bara med `multiple`). */
  maxFiles?: number;
  disabled?: boolean;
  /** Texten som visas medan en fil dras. */
  label?: string;
  /** `page` för stora ytor (en hel sida eller panel): texten följer med i fönstret. */
  size?: 'field' | 'page';
  className?: string;
}

/** Lägger filerna i ett filfält och säger till, som om de valts i filväljaren. */
function assignFiles(input: HTMLInputElement, files: File[]): boolean {
  try {
    const transfer = new DataTransfer();
    for (const file of files) transfer.items.add(file);
    input.files = transfer.files;
  } catch {
    return false;
  }
  input.dispatchEvent(new Event('change', { bubbles: true }));
  return true;
}

export function FileDropZone({
  children,
  onFiles,
  onMessage,
  inputRef,
  accept,
  multiple,
  maxFiles,
  disabled,
  label,
  size = 'field',
  className
}: FileDropZoneProps) {
  const rootRef = useRef<HTMLDivElement>(null);
  const dragActive = useFileDragActive();
  const [over, setOver] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  // En ny dragning tar bort ett gammalt meddelande; en avslutad släcker ytan.
  useEffect(() => {
    if (dragActive) setMessage(null);
    else setOver(false);
  }, [dragActive]);

  useEffect(() => {
    if (!message) return;
    const timer = setTimeout(() => setMessage(null), 10_000);
    return () => clearTimeout(timer);
  }, [message]);

  function findInput(): HTMLInputElement | null {
    if (inputRef?.current) return inputRef.current;
    return rootRef.current?.querySelector<HTMLInputElement>('input[type="file"]') ?? null;
  }

  function report(next: string | null) {
    if (onMessage) onMessage(next);
    else setMessage(next);
  }

  function onDragOver(event: DragEvent<HTMLDivElement>) {
    if (!dragHasFiles(event.dataTransfer.types)) return;
    // Något längre in har redan tagit hand om dragningen (en annan släppyta).
    if (event.defaultPrevented) {
      setOver(false);
      return;
    }
    event.preventDefault();
    event.dataTransfer.dropEffect = disabled ? 'none' : 'copy';
    if (!disabled) setOver(true);
  }

  function onDragLeave(event: DragEvent<HTMLDivElement>) {
    const next = event.relatedTarget;
    if (next instanceof Node && rootRef.current?.contains(next)) return;
    setOver(false);
  }

  function onDrop(event: DragEvent<HTMLDivElement>) {
    if (!dragHasFiles(event.dataTransfer.types)) return;
    setOver(false);
    if (event.defaultPrevented) return;
    event.preventDefault();
    if (disabled) return;

    const input = onFiles ? null : findInput();
    if (!onFiles && (!input || input.disabled)) return;
    const options = {
      accept: accept ?? input?.accept ?? '',
      multiple: multiple ?? input?.multiple ?? false,
      maxFiles
    };
    const selection = selectDroppedFiles(Array.from(event.dataTransfer.files), options);
    report(dropMessage(selection, options));
    if (selection.accepted.length === 0) return;

    if (onFiles) {
      onFiles(selection.accepted);
    } else if (input && !assignFiles(input, selection.accepted)) {
      report('Webbläsaren kunde inte ta emot filen här. Välj den med knappen i stället.');
    }
  }

  const many = multiple ?? false;
  const text = label ?? (many ? 'Släpp filerna här' : 'Släpp filen här');
  const showOverlay = dragActive && !disabled;

  return (
    <div
      ref={rootRef}
      className={`relative ${className ?? ''}`}
      onDragOver={onDragOver}
      onDragLeave={onDragLeave}
      onDrop={onDrop}
    >
      {children}
      {showOverlay ? (
        <div
          aria-hidden="true"
          style={{ margin: 0 }}
          className={`pointer-events-none absolute z-30 flex justify-center rounded-[inherit] border-2 border-dashed transition-colors ${
            // Smala ytor (en rad med ett filfält) får lite luft runt om, så texten inte krockar med fältet.
            size === 'page' ? 'inset-0 items-start' : '-inset-1.5 items-center'
          } ${over ? 'border-brand bg-canvas-subtle/95' : 'border-strong bg-surface/90'}`}
        >
          <span
            className={`inline-flex max-w-full items-center gap-2 rounded-full px-3 py-1 text-[13px] font-medium ${
              size === 'page' ? 'sticky top-[30vh] my-10 border border-default bg-surface px-4 py-2 shadow-lg shadow-movexum-svart/10' : ''
            } ${over ? 'text-brand' : 'text-foreground-muted'}`}
          >
            <Icon name="upload" size={14} />
            <span className="truncate">{text}</span>
          </span>
        </div>
      ) : null}
      {message ? (
        <p role="alert" className="mt-2 w-full basis-full text-xs font-medium text-movexum-morkorange dark:text-movexum-pastell-orange">
          {message}
        </p>
      ) : null}
    </div>
  );
}
