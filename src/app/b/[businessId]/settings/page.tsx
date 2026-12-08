import { PageHeader } from "@/components/page-header";
import { requireModule } from "@/core/permissions/require-module";
import { getTaxSettings } from "@/modules/tax/tax-settings-service";
import { SettingsHubClient } from "./settings-hub-client";

export const metadata = {
  title: "Settings",
};

export default async function SettingsPage({
  params,
  searchParams,
}: {
  params: Promise<{ businessId: string }>;
  searchParams?: Promise<{ q?: string }>;
}) {
  const { businessId } = await params;
  const queryParams = searchParams ? await searchParams : {};
  const { user, access } = await requireModule(businessId, "settings");
  const tax = getTaxSettings(businessId, user.id);

  return (
    <div className="page-container max-w-5xl space-y-5">
      <PageHeader title="Settings" description="Company setup, tax, currencies, numbering, and user access." />
      <SettingsHubClient
        businessId={businessId}
        vatRegistered={tax.vatRegistered}
        isSuperAdmin={Boolean(user.isSuperAdmin)}
        isAdmin={access.membership.role === "administrator"}
        initialQuery={queryParams.q}
      />
    </div>
  );
}
