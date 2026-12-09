'use client';

// Två saker som gäller hela fönstret medan en fil dras in från datorn:
//
// 1. Läget "en fil dras just nu" — släppytorna (`FileDropZone`) läser det via
//    `useFileDragActive` och tänds, så man ser var filen kan släppas.
// 2. Vakten: en fil som släpps UTANFÖR en yta ska inte få webbläsaren att
//    lämna sidan och öppna filen (då försvinner allt som inte sparats).
//    Fönstrets lyssnare körs sist i bubblingen, så en yta som själv tagit
//    emot släppet (`preventDefault`) märks och lämnas i fred. Vanliga
//    filfält (`<input type="file">`) tar emot släpp av sig själva och rörs
//    inte heller.
//
// Bara dragningar som bär filer berörs — text, länkar och appens egna
// dragningar (kanban, dokumentpanelen) går förbi orörda.

import { useEffect, useSyncExternalStore } from 'react';
import { dragHasFiles } from '@/lib/file-drop';

let active = false;
let attached = false;
let clearTimer: ReturnType<typeof setTimeout> | null = null;
const listeners = new Set<() => void>();

function setActive(next: boolean) {
  if (active === next) return;
  active = next;
  for (const listener of listeners) listener();
}

function scheduleClear(ms: number) {
  if (clearTimer) clearTimeout(clearTimer);
  clearTimer = setTimeout(() => {
    clearTimer = null;
    setActive(false);
  }, ms);
}

function isNativeFileInput(target: EventTarget | null): boolean {
  return target instanceof HTMLInputElement && target.type === 'file';
}

function attach() {
  if (attached || typeof window === 'undefined') return;
  attached = true;

  const onDragOver = (event: DragEvent) => {
    if (!dragHasFiles(event.dataTransfer?.types)) return;
    setActive(true);
    // `dragover` kommer tätt så länge filen hålls över fönstret. Uteblir den
    // har dragningen lämnat fönstret eller avbrutits (Esc) utan att vi fått
    // något annat besked.
    scheduleClear(700);
    if (event.defaultPrevented || isNativeFileInput(event.target)) return;
    event.preventDefault();
    if (event.dataTransfer) event.dataTransfer.dropEffect = 'none';
  };

  const onDragLeave = (event: DragEvent) => {
    if (!dragHasFiles(event.dataTransfer?.types)) return;
    // Utan `relatedTarget` har pekaren lämnat fönstret. Kort fördröjning:
    // Safari rapporterar aldrig `relatedTarget`, och nästa `dragover` hinner
    // då avbryta släckningen.
    if (event.relatedTarget === null) scheduleClear(80);
  };

  const onDropCapture = () => {
    if (clearTimer) clearTimeout(clearTimer);
    clearTimer = null;
    setActive(false);
  };

  const onDrop = (event: DragEvent) => {
    if (!dragHasFiles(event.dataTransfer?.types)) return;
    if (event.defaultPrevented || isNativeFileInput(event.target)) return;
    event.preventDefault();
  };

  window.addEventListener('dragenter', onDragOver);
  window.addEventListener('dragover', onDragOver);
  window.addEventListener('dragleave', onDragLeave);
  // Fångstfasen: läget släcks även när en yta stoppar bubblingen.
  window.addEventListener('drop', onDropCapture, true);
  window.addEventListener('dragend', onDropCapture, true);
  window.addEventListener('drop', onDrop);
}

function subscribe(listener: () => void) {
  attach();
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Sant medan en fil från datorn dras över fönstret. */
export function useFileDragActive(): boolean {
  return useSyncExternalStore(
    subscribe,
    () => active,
    () => false
  );
}

/** Monteras en gång i rotlayouten. */
export function FileDropGuard() {
  useEffect(() => {
    attach();
  }, []);
  return null;
}
