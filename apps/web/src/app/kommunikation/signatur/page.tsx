import Link from 'next/link';
import { redirect } from 'next/navigation';
import { getServerPb, requireUser } from '@/lib/auth.server';
import { canAccessModuleForUser, hasRole } from '@/lib/rbac';
import { PageShell } from '@/components/PageShell';
import { chatAgentHref } from '@platform/shared';
import { getCommAgent } from '@/lib/communication/agents';
import { loadCommAgents } from '@/lib/communication/data';
import { SIGNATURE_DEFAULT_WEBSITE } from '@/lib/communication/email-signature';
import { QUIET } from '../ui';
import SignatureBuilder from './SignatureBuilder';

export const dynamic = 'force-dynamic';

/**
 * Signaturbyggaren (CLAUDE.md § 62.9): e-postsignatur i Movexums format ur
 * användarens egna uppgifter — deterministisk, ingen AI. Namn och e-post
 * förifylls från kontot och titeln från profilen; inget sparas på servern.
 */
export default async function SignaturPage() {
  const user = await requireUser();
  if (!canAccessModuleForUser(user.roles, 'kommunikation', user.enabledModules)) redirect('/hem');

  const pb = await getServerPb();
  let title = '';
  try {
    const me = await pb.collection('users').getOne(user.id, { fields: 'title' });
    title = String(me.title ?? '').trim();
  } catch {
    /* fail-soft — titeln fylls i för hand */
  }

  // Vill man hellre beskriva signaturen i ord finns agenten kvar i chatten.
  const canChat = hasRole(user.roles, ['admin', 'incubator_lead', 'coach', 'mentor']);
  const def = getCommAgent('comm_signatur');
  const agent = canChat ? (await loadCommAgents(pb, user.tenant)).get('comm_signatur') : undefined;
  const chatHref = def && agent?.active ? chatAgentHref(agent.id, def.starterPrompt) : null;

  return (
    <PageShell title="E-postsignatur">
      <div className="w-full max-w-[1280px] space-y-8 py-6">
        <header className="space-y-3">
          <Link href="/kommunikation#mallar" className={`text-[13px] ${QUIET}`}>
            ← Kommunikation
          </Link>
          <h2 className="max-w-2xl font-heading text-[28px] font-semibold leading-tight text-foreground">
            Din e-postsignatur i Movexums format
          </h2>
          <p className="max-w-2xl text-[14px] leading-relaxed text-foreground-muted">
            Fyll i dina uppgifter, kopiera signaturen och klistra in den i Outlook. Alla får samma uppställning — en
            fullständig för nya mejl och en kort för svar.
          </p>
        </header>
        <SignatureBuilder
          defaults={{
            name: user.name || '',
            title,
            organization: user.tenantName || 'Movexum',
            phone: '',
            email: user.email || '',
            website: SIGNATURE_DEFAULT_WEBSITE,
            linkedin: '',
            booking: ''
          }}
          chatHref={chatHref}
        />
      </div>
    </PageShell>
  );
}
