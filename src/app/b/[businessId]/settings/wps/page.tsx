import { redirect } from "next/navigation";
import { requireModule } from "@/core/permissions/require-module";
import { SettingsShell } from "@/components/settings-shell";
import { settingsWayBack } from "@/modules/shared/page-title";
import { getBusinessProfile } from "@/modules/business-profile/business-profile-service";
import { WpsDetailsForm } from "@/modules/business-profile/business-profile-form";

export const metadata = { title: "Salary file (WPS)" };

export default async function WpsSettingsPage({ params }: { params: Promise<{ businessId: string }> }) {
  const { businessId } = await params;
  const { user, access } = await requireModule(businessId, "settings");
  if (!access.modules.includes("payroll")) redirect(`/b/${businessId}/settings`);
  return (
    <SettingsShell businessId={businessId} {...await settingsWayBack(businessId)} title="Salary file (WPS)">
      <WpsDetailsForm businessId={businessId} initial={getBusinessProfile(businessId, user.id)} isAdmin={access.membership.role === "administrator"} />
    </SettingsShell>
  );
}
