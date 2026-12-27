import { eq } from "drizzle-orm";
import { ChevronLeft } from "lucide-react";
import Link from "@/components/ui/link";
import { PageHeader } from "@/components/page-header";
import { SettingsTabs } from "@/components/settings-tabs";
import { TopShell } from "@/components/top-shell";
import { requireUser } from "@/core/auth/session";
import { getSystemDb } from "@/core/db/system";
import { userSettings, users } from "@/core/db/system-schema";
import { AppearanceForm } from "@/modules/appearance/appearance-form";
import { normalizeAppearance } from "@/modules/appearance/appearance-options";
import { ProfileClient } from "../b/[businessId]/settings/profile/profile-client";

export const metadata = { title: "My account" };

/** Account settings that don't belong to a business: name, password and appearance. */
export default async function ProfilePage() {
  const user = await requireUser();
  const db = getSystemDb();
  const account = db.select().from(users).where(eq(users.id, user.id)).get();
  const settings = db.select().from(userSettings).where(eq(userSettings.userId, user.id)).get();
  const roleLabel = account?.isSuperAdmin ? "Platform admin" : account?.isTenantAdmin ? "Account owner" : "Team member";
  const backHref = account?.isSuperAdmin ? "/admin" : "/businesses";

  return (
    <TopShell user={user}>
      <main className="page-container max-w-5xl space-y-5">
        <Link
          href={backHref}
          className="inline-flex items-center gap-1 text-xs font-medium text-muted-foreground transition-colors hover:text-foreground"
        >
          <ChevronLeft className="size-3.5" /> {account?.isSuperAdmin ? "Platform admin" : "My businesses"}
        </Link>
        <PageHeader title="My account" />
        <SettingsTabs
          ariaLabel="My account sections"
          tabs={[
            {
              value: "profile",
              label: "Profile & password",
              content: <ProfileClient user={{ id: user.id, name: user.name, email: user.email }} role={roleLabel} />,
            },
            {
              value: "appearance",
              label: "Appearance",
              content: <AppearanceForm initial={normalizeAppearance({ themeFont: settings?.themeFont, themeSize: settings?.themeSize })} />,
            },
          ]}
        />
      </main>
    </TopShell>
  );
}
