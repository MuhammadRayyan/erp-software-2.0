import { requireModule } from "@/core/permissions/require-module";
import { SettingsShell } from "@/components/settings-shell";
import { SettingsTabs } from "@/components/settings-tabs";
import { getBusinessProfile } from "@/modules/business-profile/business-profile-service";
import { BusinessProfileForm } from "@/modules/business-profile/business-profile-form";
import { LocalizationForm } from "@/modules/business-profile/localization-form";

export const metadata = {
  title: "Business profile",
};

export default async function BusinessProfileSettingsPage({ params }: { params: Promise<{ businessId: string }> }) {
  const { businessId } = await params;
  const { user, access } = await requireModule(businessId, "settings");
  const profile = getBusinessProfile(businessId, user.id);
  const isAdmin = access.membership.role === "administrator";

  return (
    <SettingsShell
      businessId={businessId}
      title="Business profile"
      description="Your company details and logo, and how dates and times are shown."
    >
      <SettingsTabs
        ariaLabel="Business profile sections"
        tabs={[
          {
            value: "company",
            label: "Company & branding",
            content: <BusinessProfileForm businessId={businessId} initial={profile} isAdmin={isAdmin} />,
          },
          {
            value: "regional",
            label: "Regional formats",
            content: <LocalizationForm businessId={businessId} initial={profile} isAdmin={isAdmin} />,
          },
        ]}
      />
    </SettingsShell>
  );
}
