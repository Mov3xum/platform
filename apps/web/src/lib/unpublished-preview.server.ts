import 'server-only';
import { getCurrentUser, getServerPb } from '@/lib/auth.server';
import { hasRole } from '@/lib/rbac';
import { toSurvey } from '@/lib/surveys/store';
import type { CompassModule } from '@/lib/compass/types';

// En publik enkät (/u/<slug>) eller Startupkompass-modul (/m/<slug>) svarar
// "finns inte" tills den publicerats — chatten och byggarna skapar dem som
// opublicerade utkast (§ 31.3, § 47.6). För en anonym besökare ska det stå
// kvar så (vi avslöjar inte att ett utkast finns). Är det i stället personal i
// samma tenant som öppnar länken får de veta varför och var den publiceras.
// Läsningen sker med användarens EGEN token (RLS § 21) och filtreras på den
// inloggades tenant — aldrig superuser, aldrig en annan tenants post.

const STAFF = ['admin', 'incubator_lead', 'coach'] as const;

export interface UnpublishedNotice {
  kind: 'survey' | 'module';
  name: string;
  /** Varför sidan inte visas publikt, i klartext. */
  reason: string;
  /** Byggaren där den publiceras. */
  editHref: string;
  /** Förhandsgranskning för personal, när en sådan finns. */
  previewHref?: string;
}

function validSlug(slug: string): string | null {
  const s = (slug || '').trim();
  return s && s.length <= 80 && /^[a-zA-Z0-9_-]+$/.test(s) ? s : null;
}

async function staffViewer() {
  const user = await getCurrentUser();
  if (!user || !user.tenant || !hasRole(user.roles, [...STAFF])) return null;
  return user;
}

export async function unpublishedSurveyNotice(slug: string): Promise<UnpublishedNotice | null> {
  const s = validSlug(slug);
  if (!s) return null;
  const user = await staffViewer();
  if (!user) return null;
  try {
    const pb = await getServerPb();
    const rec = await pb
      .collection('surveys')
      .getFirstListItem(pb.filter('tenant = {:t} && public_slug = {:s}', { t: user.tenant, s }));
    const survey = toSurvey(rec as never);
    if (survey.tenant !== user.tenant) return null;
    const reason = survey.is_template
      ? 'Det här är en mall — mallar tar aldrig emot svar.'
      : !survey.is_active
        ? 'Enkäten är inte publicerad ännu. Länken börjar fungera när den publiceras i byggaren.'
        : survey.questions.length === 0
          ? 'Enkäten har inga frågor ännu, så den visas inte publikt.'
          : null;
    if (!reason) return null;
    return {
      kind: 'survey',
      name: survey.name || 'Enkät',
      reason,
      editHref: `/inflode/utvardering/${survey.id}`
    };
  } catch {
    return null;
  }
}

export async function unpublishedModuleNotice(slug: string): Promise<UnpublishedNotice | null> {
  const s = validSlug(slug);
  if (!s) return null;
  const user = await staffViewer();
  if (!user) return null;
  try {
    const pb = await getServerPb();
    const mod = await pb
      .collection('compass_modules')
      .getFirstListItem<CompassModule>(
        pb.filter('tenant = {:t} && (public_slug = {:s} || slug = {:s})', { t: user.tenant, s })
      );
    if (mod.tenant !== user.tenant) return null;
    const reason = !mod.is_active
      ? 'Modulen är inte publicerad ännu. Länken börjar fungera när den publiceras i modul-admin.'
      : !mod.public_url_enabled
        ? 'Modulens publika länk är avstängd. Slå på den i modul-admin.'
        : null;
    if (!reason) return null;
    return {
      kind: 'module',
      name: mod.name || 'Modul',
      reason,
      editHref: `/startupkompassen/admin/modules/${encodeURIComponent(mod.slug)}`,
      previewHref: `/startupkompassen/m/${encodeURIComponent(mod.slug)}`
    };
  } catch {
    return null;
  }
}
