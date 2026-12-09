import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { getCurrentUser } from '@/lib/auth.server';
import { chromeLogoUrls } from '@/lib/documents/logos.server';
import { getPublicPbUrl } from '@/lib/pb-url';
import { loadPublicLoginBranding, resolveLoginBrandingTenant } from '@/lib/login-branding.server';
import { LoginLanding } from '@/components/login/LoginLanding';
import { sanitizeAppPath } from '@/lib/relative-redirect';
import { LOGIN_HINT_COOKIE, parseLoginHint } from '@/lib/login-hint';

export const metadata = {
  title: 'Logga in — Movexum'
};

// Alltid färsk: utseendet (CLAUDE.md § 48) läses per request så att en
// admins sparade mall/bild syns direkt för alla som loggar in.
export const dynamic = 'force-dynamic';

export default async function LoginPage({
  searchParams
}: {
  searchParams: Promise<{ next?: string; forhandsgranska?: string }>;
}) {
  const user = await getCurrentUser();
  const params = await searchParams;
  // Öppen-redirect-skydd: `next` kommer från URL:en och används både i
  // `redirect()` nedan (inloggad) och som formulärets mål — bara app-sökvägar.
  const next = sanitizeAppPath(params.next, '/dashboard');
  // Admin förhandsgranskar från Inställningar → Logotyp & varumärke: en
  // inloggad användare skulle annars redirectas bort från /login.
  const preview = Boolean(user) && params.forhandsgranska === '1';

  if (user && !preview) {
    redirect(next);
  }

  // Inloggningssidan är oinloggad — utseendet kommer från den tenant
  // deployen resolvar (§ 48), inte från någon session. Fail-soft: standard
  // vid saknad superuser eller läsfel.
  const [branding, tenantRow] = await Promise.all([
    loadPublicLoginBranding(),
    resolveLoginBrandingTenant()
  ]);
  const pbUrl = getPublicPbUrl();
  const logoLightUrl =
    tenantRow && typeof tenantRow.logo_light === 'string' && tenantRow.logo_light
      ? `${pbUrl}/api/files/tenants/${tenantRow.id}/${tenantRow.logo_light}`
      : undefined;
  const logoDarkUrl =
    tenantRow && typeof tenantRow.logo_dark === 'string' && tenantRow.logo_dark
      ? `${pbUrl}/api/files/tenants/${tenantRow.id}/${tenantRow.logo_dark}`
      : undefined;
  // Saknas en logotyp under Inställningar → Utseende används den som laddats
  // upp i Kommunikationsportalen (§ 66) — aldrig texten när en bild finns.
  const logos = await chromeLogoUrls(tenantRow?.id ?? '', { light: logoLightUrl, dark: logoDarkUrl });

  // "Kom ihåg mig" (§ 68): valet och e-postadressen från förra inloggningen
  // på den här enheten fylls i på servern, så de står där från start.
  const hint = parseLoginHint((await cookies()).get(LOGIN_HINT_COOKIE)?.value);

  return (
    <LoginLanding
      view={branding.view}
      hint={hint}
      next={next}
      logoLightUrl={logos.light}
      logoDarkUrl={logos.dark}
      preview={preview}
    />
  );
}
