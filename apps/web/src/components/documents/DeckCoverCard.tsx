'use client';

import { useMemo } from 'react';
import type { GeneratedFileRef } from '@platform/shared';
import type { DocumentSpec } from '@/lib/documents/types';
import type { DocumentLogoRefs } from '@/lib/documents/doc-edit';
import { SlideCanvas } from './DeckView';
import { DocLogosProvider } from './DocLogo';

// Presentationens omslag på kortet i chatten (§ 17.3). Samma komponent som
// ritar första bilden i dokumentpanelen (`SlideCanvas`) — foto, logotyp,
// etikett, titel och datum står därför som i filen. Skrivskyddad: kortet
// öppnar dokumentet, texten ändras i panelen.

/** Omslagsfotot som miniatyr via Kommunikationsportalens tenant-scopade proxy. */
function coverPhotoUrl(id: string | undefined): string | undefined {
  return id && /^[a-z0-9]{15}$/.test(id) ? `/api/kommunikation/resources/${id}/file?thumb=1` : undefined;
}

export function DeckCoverCard({ file }: { file: GeneratedFileRef }) {
  const cover = file.cover;
  const spec = useMemo<DocumentSpec>(
    () => ({
      kind: 'pptx',
      title: file.title || file.filename,
      ...(cover?.subtitle ? { subtitle: cover.subtitle } : {}),
      ...(cover?.eyebrow ? { eyebrow: cover.eyebrow } : {})
    }),
    [file.title, file.filename, cover?.subtitle, cover?.eyebrow]
  );
  const logos = useMemo<DocumentLogoRefs>(() => ({ light: null, dark: cover?.logo ?? null }), [cover?.logo]);
  return (
    <DocLogosProvider logos={logos}>
      <div className="mx-doc">
        <div className="mx-slide-frame" data-card="true">
          <SlideCanvas spec={spec} index={-1} photo={coverPhotoUrl(cover?.photo_id)} pageNo={1} />
        </div>
      </div>
    </DocLogosProvider>
  );
}
