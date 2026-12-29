import { requireModule } from "@/core/permissions/require-module";
import { SettingsShell } from "@/components/settings-shell";
import { settingsWayBack } from "@/modules/shared/way-back-label";
import { getBusinessProfile } from "@/modules/business-profile/business-profile-service";
import { BusinessProfileTabs } from "@/modules/business-profile/business-profile-form";
import { LocalizationForm } from "@/modules/business-profile/localization-form";
import { redirectToSettingsTab } from "../_lib/redirect-to-tab";

export const metadata = {
  title: "Business profile",
};

export default async function BusinessProfileSettingsPage({
  params,
  searchParams,
}: {
  params: Promise<{ businessId: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { businessId } = await params;
  // The single "Company & branding" tab became Details / Contact & address / Branding.
  if ((await searchParams).tab === "company") {
    return redirectToSettingsTab(params, "business-profile", "details", searchParams);
  }
  const { user, access } = await requireModule(businessId, "settings");
  const profile = getBusinessProfile(businessId, user.id);
  const isAdmin = access.membership.role === "administrator";

  return (
    <SettingsShell
      businessId={businessId}
      {...await settingsWayBack(businessId)}
      title="Business profile"
    >
      <BusinessProfileTabs
        businessId={businessId}
        initial={profile}
        isAdmin={isAdmin}
        regional={<LocalizationForm businessId={businessId} initial={profile} isAdmin={isAdmin} />}
      />
    </SettingsShell>
  );
}
