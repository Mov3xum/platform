/**
 * Dra-och-släpp av filer — REN logik (ingen DOM), delad av släppytan
 * (`components/FileDropZone.tsx`) och vakten som hindrar webbläsaren från att
 * öppna en fil som släpps utanför en yta (`components/FileDropGuard.tsx`).
 *
 * Filtret här är en hjälp till användaren (tydligt besked direkt), aldrig
 * säkerhetsgränsen: varje route/action validerar typ och storlek själv.
 */

/** Sant när en dragning bär filer (inte text, länkar eller appens egna dragningar). */
export function dragHasFiles(types: readonly string[] | ArrayLike<string> | null | undefined): boolean {
  if (!types) return false;
  return Array.from(types).includes('Files');
}

export interface DroppedFileInfo {
  name: string;
  type: string;
}

/**
 * Typ per filändelse, för filer där webbläsaren inte rapporterar någon typ
 * (t.ex. `.md` på Windows) eller rapporterar programmets typ i stället för
 * formatets (`.csv` märks `application/vnd.ms-excel` när Excel är installerat).
 */
const MIME_BY_EXTENSION: Record<string, string> = {
  pdf: 'application/pdf',
  txt: 'text/plain',
  md: 'text/markdown',
  csv: 'text/csv',
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
  gif: 'image/gif',
  svg: 'image/svg+xml',
  doc: 'application/msword',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xls: 'application/vnd.ms-excel',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  ppt: 'application/vnd.ms-powerpoint',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  mp4: 'video/mp4',
  webm: 'video/webm',
  mov: 'video/quicktime'
};

export function fileExtension(name: string): string {
  const dot = name.lastIndexOf('.');
  if (dot <= 0 || dot === name.length - 1) return '';
  return name.slice(dot + 1).toLowerCase();
}

/** Delar ett `accept`-attribut i sina delar (`.pdf`, `image/*`, `text/csv`), i gemener. */
export function parseAccept(accept: string | null | undefined): string[] {
  if (!accept) return [];
  return accept
    .split(',')
    .map((token) => token.trim().toLowerCase())
    .filter(Boolean);
}

function mimeMatches(mime: string, token: string): boolean {
  if (!mime) return false;
  if (token.endsWith('/*')) return mime.startsWith(token.slice(0, -1));
  return mime === token;
}

/**
 * Samma regel som filväljaren tillämpar på `accept`: en fil godtas om dess
 * ändelse eller typ finns med. Tomt `accept` godtar allt.
 */
export function fileMatchesAccept(file: DroppedFileInfo, accept: string | null | undefined): boolean {
  const tokens = parseAccept(accept);
  if (tokens.length === 0) return true;
  const ext = fileExtension(file.name);
  const reported = (file.type || '').toLowerCase();
  const byExtension = ext ? (MIME_BY_EXTENSION[ext] ?? '') : '';
  return tokens.some((token) => {
    if (token.startsWith('.')) return ext !== '' && token === `.${ext}`;
    return mimeMatches(reported, token) || mimeMatches(byExtension, token);
  });
}

export interface DropSelection<T extends DroppedFileInfo> {
  /** Filerna som ska användas, i den ordning de släpptes. */
  accepted: T[];
  /** Namn på filer vars format inte godtas här. */
  rejected: string[];
  /** Antal godkända filer som inte togs med (fler än ytan tar emot). */
  overflow: number;
}

/**
 * Väljer ut vilka släppta filer en yta tar emot. Utan `multiple` tas den
 * första godkända filen; `maxFiles` sätter ett tak för ytor som tar flera.
 */
export function selectDroppedFiles<T extends DroppedFileInfo>(
  files: readonly T[],
  options: { accept?: string | null; multiple?: boolean; maxFiles?: number } = {}
): DropSelection<T> {
  const accepted: T[] = [];
  const rejected: string[] = [];
  for (const file of files) {
    if (fileMatchesAccept(file, options.accept)) accepted.push(file);
    else rejected.push(file.name);
  }
  const limit = options.multiple ? Math.max(1, options.maxFiles ?? Number.POSITIVE_INFINITY) : 1;
  const kept = accepted.slice(0, limit);
  return { accepted: kept, rejected, overflow: accepted.length - kept.length };
}

/** Läsbar lista över formaten i ett `accept`-attribut: "PDF, DOCX, bilder". */
export function describeAccept(accept: string | null | undefined): string {
  const labels: string[] = [];
  const add = (label: string) => {
    if (label && !labels.includes(label)) labels.push(label);
  };
  for (const token of parseAccept(accept)) {
    if (token.startsWith('.')) {
      // ".jpg" och ".jpeg" är samma format — visa det en gång.
      add(token === '.jpeg' ? 'JPG' : token.slice(1).toUpperCase());
    } else if (token === 'image/*') {
      add('bilder');
    } else if (token === 'video/*') {
      add('film');
    } else if (token === 'audio/*') {
      add('ljud');
    } else {
      const ext = Object.keys(MIME_BY_EXTENSION).find((key) => MIME_BY_EXTENSION[key] === token);
      // "jpg" och "jpeg" delar typ — visa den korta.
      if (ext) add(ext.toUpperCase());
    }
  }
  return labels.join(', ');
}

/**
 * Meddelandet som visas när något av det som släpptes inte togs emot.
 * `null` när allt gick igenom.
 */
export function dropMessage(
  selection: Pick<DropSelection<DroppedFileInfo>, 'rejected' | 'overflow'> & { accepted: readonly unknown[] },
  options: { accept?: string | null; multiple?: boolean } = {}
): string | null {
  const parts: string[] = [];
  if (selection.rejected.length > 0) {
    const names =
      selection.rejected.length <= 2
        ? selection.rejected.map((name) => `"${name}"`).join(' och ')
        : `${selection.rejected.length} filer`;
    const formats = describeAccept(options.accept);
    const verb = selection.rejected.length === 1 ? 'har ett format' : 'har format';
    parts.push(`${names} ${verb} som inte går att ladda upp här.${formats ? ` Tillåtna format: ${formats}.` : ''}`);
  }
  if (selection.overflow > 0) {
    parts.push(
      options.multiple
        ? `${selection.overflow} ${selection.overflow === 1 ? 'fil' : 'filer'} togs inte med — för många på en gång.`
        : 'Här går det att ladda upp en fil i taget — den första togs med.'
    );
  }
  if (parts.length === 0 && selection.accepted.length === 0) return 'Inga filer att ladda upp.';
  return parts.length > 0 ? parts.join(' ') : null;
}
