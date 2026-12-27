import { notFound } from "next/navigation";
import { eq } from "drizzle-orm";
import { SettingsShell } from "@/components/settings-shell";
import { SettingsTabs } from "@/components/settings-tabs";
import { requireUser } from "@/core/auth/session";
import { getBusinessForUser } from "@/core/businesses/business-service";
import { getSystemDb } from "@/core/db/system";
import { userSettings } from "@/core/db/system-schema";
import { hasAccountFeature } from "@/core/permissions/permissions";
import { AppearanceForm } from "@/modules/appearance/appearance-form";
import { normalizeAppearance } from "@/modules/appearance/appearance-options";
import { getBusinessProfile } from "@/modules/business-profile/business-profile-service";
import { SignatureEditorCard } from "@/modules/email/components/signature-editor-card";
import { getEmailSignatures } from "@/modules/email/email-signature-service";
import { DisplayPreferencesSection } from "../_sections/display-preferences";
import { ProfileClient } from "./profile-client";

export const metadata = {
  title: "My account",
};

/**
 * Everything that belongs to the signed-in person: name and password, email
 * signature, appearance, and display preferences. Open to every member.
 */
export default async function ProfilePage({ params }: { params: Promise<{ businessId: string }> }) {
  const { businessId } = await params;
  const user = await requireUser();
  const access = getBusinessForUser(businessId, user.id);

  if (!access) {
    notFound();
  }

  const settings = await getSystemDb().select().from(userSettings).where(eq(userSettings.userId, user.id)).get();

  return (
    <SettingsShell
      businessId={businessId}
      title="My account"
    >
      <SettingsTabs
        ariaLabel="My account sections"
        tabs={[
          {
            value: "profile",
            label: "Profile & password",
            content: (
              <div className="space-y-5">
                <ProfileClient user={{ id: user.id, name: user.name, email: user.email }} role={access.membership.role} />
                {hasAccountFeature(businessId, user.id, "email.send_documents") ? (
                  <SignatureEditorCard
                    businessId={businessId}
                    kind="personal"
                    title="Your email signature"
                    description="Added under the emails you send. Leave it empty to use the business signature."
                    initialHtml={getEmailSignatures(businessId, user.id).personal}
                    logoUrl={getBusinessProfile(businessId, user.id).logoUrl}
                  />
                ) : null}
              </div>
            ),
          },
          {
            value: "appearance",
            label: "Appearance",
            content: (
              <AppearanceForm initial={normalizeAppearance({ themeFont: settings?.themeFont, themeSize: settings?.themeSize })} />
            ),
          },
          {
            value: "preferences",
            label: "Display preferences",
            content: <DisplayPreferencesSection businessId={businessId} userId={user.id} />,
          },
        ]}
      />
    </SettingsShell>
  );
}
