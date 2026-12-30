import { redirect } from "next/navigation";
import { SettingsShell } from "@/components/settings-shell";
import { requireModule } from "@/core/permissions/require-module";
import { settingsWayBack } from "@/modules/shared/page-title";
import { BusinessBasicsForm } from "@/modules/onboarding/business-basics-form";
import { getBusinessBasics } from "@/modules/onboarding/business-basics-service";

export const metadata = { title: "Business details and VAT" };

/** The first step of "Get started"; later the same is under Business details, VAT and Defaults. */
export default async function BusinessBasicsPage({ params }: { params: Promise<{ businessId: string }> }) {
  const { businessId } = await params;
  const { user, access } = await requireModule(businessId, "settings");
  if (access.membership.role !== "administrator") redirect(`/b/${businessId}/settings`);
  return (
    <SettingsShell businessId={businessId} backHref={`/b/${businessId}/overview`} backLabel="Overview" {...await settingsWayBack(businessId)} title="Business details and VAT">
      <BusinessBasicsForm businessId={businessId} initial={getBusinessBasics(businessId, user.id)} />
    </SettingsShell>
  );
}
