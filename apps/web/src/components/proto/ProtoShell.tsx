import type { SessionUser } from '@/lib/auth.server';
import { ProtoRail } from './ProtoRail';
import { ProtoTopBar } from './ProtoTopBar';
import { MainColumn } from './MainColumn';
import { MobileRailProvider, MobileRailBackdrop } from './MobileRail';
import type { SwitchableStartup } from './StartupSwitcher';
import { MobileBottomNav } from './MobileBottomNav';
import { SessionGuard } from './SessionGuard';
import { ActivityBeacon } from './ActivityBeacon';
import { InstallPrompt } from '@/components/pwa/InstallPrompt';
import { buildMobileNav } from '@/lib/mobile-nav';
import { canAccessModuleForUser } from '@/lib/rbac';
import { isPureStartupMember } from '@platform/shared';

interface Props {
  user: SessionUser;
  children: React.ReactNode;
  counts?: Record<string, number>;
  switchableStartups?: SwitchableStartup[];
  /**
   * Logotyperna i sidmenyn (§ 66), lösta av AppShell: det som valts under
   * Inställningar → Utseende, annars Kommunikationsportalens logotyp. Den här
   * filen når klientpaketet via `components/proto/index.ts` och får därför
   * inte själv importera serverkod.
   */
  logos?: { light?: string; dark?: string };
}

export function ProtoShell({ user, children, counts, switchableStartups, logos }: Props) {
  // Bottom-menyn (§ 35) — samma RBAC-filter som railen, beräknad server-side.
  const mobileNav = buildMobileNav(user.roles, user.enabledModules, counts ?? {}, canAccessModuleForUser);
  // Klockan (§ 50): "Visa alla" leder till Mina uppgifter när personen har den
  // sidan; en ren bolagsmedlem har den inte i sin meny (§ 22).
  const notificationsHref =
    !isPureStartupMember(user.roles) && canAccessModuleForUser(user.roles, 'inkorg', user.enabledModules)
      ? '/inkorg#notiser'
      : null;

  return (
    <MobileRailProvider>
      <SessionGuard />
      <ActivityBeacon />
      <ProtoRail
        user={{
          id: user.id,
          name: user.name,
          email: user.email,
          avatarUrl: user.avatarUrl,
          tenantLogoLightUrl: logos?.light ?? user.tenantLogoLightUrl,
          tenantLogoDarkUrl: logos?.dark ?? user.tenantLogoDarkUrl,
          roles: user.roles,
          enabledModules: user.enabledModules
        }}
        counts={counts}
        switchableStartups={switchableStartups}
      />
      <MobileRailBackdrop />
      <MainColumn>
        <ProtoTopBar
          unseenNotifications={counts?.notiser ?? 0}
          notificationsHref={notificationsHref}
          roleSwitch={
            user.roleSwitch
              ? {
                  active: user.roleSwitch.active,
                  startupId: user.roleSwitch.startupId,
                  startupName: user.roleSwitch.startupName
                }
              : undefined
          }
        />
        <main className="mx-view">{children}</main>
      </MainColumn>
      <InstallPrompt />
      {mobileNav && <MobileBottomNav nav={mobileNav} />}
    </MobileRailProvider>
  );
}
