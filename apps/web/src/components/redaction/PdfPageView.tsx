'use client';

import { useEffect, useRef, useState, type ReactNode } from 'react';
import type { PDFDocumentProxy } from 'pdfjs-dist';
import { renderPage, type PageSize } from './pdf-client';

/**
 * En sida ur en PDF, ritad på en canvas när den är nära bildytan och släppt
 * när den är långt bort (minnet hålls nere även för långa handlingar).
 * `children` läggs ovanpå sidan (maskningar, sökträffar).
 */
export function PdfPageView({
  doc,
  pageNumber,
  size,
  width,
  children
}: {
  doc: PDFDocumentProxy;
  pageNumber: number;
  size: PageSize;
  /** Sidans bredd på skärmen, i CSS-pixlar. */
  width: number;
  children?: ReactNode;
}) {
  const holderRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [near, setNear] = useState(false);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    const el = holderRef.current;
    if (!el) return;
    const observer = new IntersectionObserver((entries) => setNear(entries.some((e) => e.isIntersecting)), {
      rootMargin: '1400px 0px'
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    if (!near) {
      canvas.width = 0;
      canvas.height = 0;
      return;
    }
    let cancelled = false;
    let cancelRender: (() => void) | null = null;
    setFailed(false);
    (async () => {
      try {
        const page = await doc.getPage(pageNumber);
        if (cancelled) return;
        const dpr = Math.min(window.devicePixelRatio || 1, 2);
        const task = await renderPage(page, (width * dpr) / size.width, canvas);
        cancelRender = task.cancel;
        await task.done;
      } catch {
        if (!cancelled) setFailed(true);
      }
    })();
    return () => {
      cancelled = true;
      cancelRender?.();
    };
  }, [near, doc, pageNumber, width, size.width]);

  const height = (width * size.height) / size.width;
  return (
    <div
      ref={holderRef}
      data-page={pageNumber}
      className="relative mx-auto bg-movexum-vit shadow-md shadow-movexum-svart/10"
      style={{ width, height }}
    >
      <canvas ref={canvasRef} className="block h-full w-full" aria-label={`Sidan ${pageNumber}`} />
      {failed && (
        <div className="absolute inset-0 flex items-center justify-center p-6 text-center text-sm text-movexum-morkorange">
          Sidan {pageNumber} kunde inte visas.
        </div>
      )}
      <div className="absolute inset-0">{children}</div>
    </div>
  );
}
