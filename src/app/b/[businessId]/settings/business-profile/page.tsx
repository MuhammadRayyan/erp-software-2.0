import { requireModule } from "@/core/permissions/require-module";
import { SettingsShell } from "@/components/settings-shell";
import { settingsWayBack } from "@/modules/shared/page-title";
import { getBusinessProfile } from "@/modules/business-profile/business-profile-service";
import { BusinessProfileTabs } from "@/modules/business-profile/business-profile-form";
import { LocalizationForm } from "@/modules/business-profile/localization-form";
import { redirectToSettingsTab } from "../_lib/redirect-to-tab";

export const metadata = {
  title: "Business details",
};

export default async function BusinessProfileSettingsPage({
  params,
  searchParams,
}: {
  params: Promise<{ businessId: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { businessId } = await params;
  // The tabs "Company & branding" and "Branding" are part of Details now.
  if (["company", "branding"].includes(String((await searchParams).tab))) {
    return redirectToSettingsTab(params, "business-profile", "details", searchParams);
  }
  const { user, access } = await requireModule(businessId, "settings");
  const profile = getBusinessProfile(businessId, user.id);
  const isAdmin = access.membership.role === "administrator";

  return (
    <SettingsShell
      businessId={businessId}
      {...await settingsWayBack(businessId)}
      title="Business details"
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
