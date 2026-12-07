import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { mostUsedTags } from '@platform/shared';
import { listPublishedNeeds } from '@/lib/talent/public';
import { StudentProfileForm } from '@/components/talent/StudentProfileForm';
import { loadTalentPublic } from '../_data';
import { PublicCard, TalentPublicShell } from '../_shell';

export const dynamic = 'force-dynamic';
export const metadata: Metadata = { title: 'Skapa studentprofil', robots: { index: false } };

export default async function RegisterPage({ params }: { params: Promise<{ tenant: string }> }) {
  const { tenant } = await params;
  const { resolved, branding, student, vocabulary } = await loadTalentPublic(tenant);
  if (student) redirect(`/s/${encodeURIComponent(resolved.tenant.slug)}/jag`);
  // Förslag i hashtag-väljaren: det bolagens publicerade uppdrag efterfrågar just nu.
  const { items: needs } = await listPublishedNeeds(resolved);
  const suggestedTags = mostUsedTags(needs.map((n) => n.tags), 14);
  return (
    <TalentPublicShell
      tenant={resolved.tenant}
      branding={branding}
      student={null}
      active="registrera"
      title="Skapa din studentprofil"
      body="Tar ungefär två minuter. Berätta vad du läser, vad du söker och vad du kan. Vi bekräftar din e-post med en länk — inget lösenord behövs. Bolagen ser din profil anonymt tills du själv tar kontakt."
    >
      <PublicCard>
        <StudentProfileForm tenantSlug={resolved.tenant.slug} tenantName={resolved.tenant.name} vocabulary={vocabulary} mode="register" suggestedTags={suggestedTags} />
      </PublicCard>
    </TalentPublicShell>
  );
}
