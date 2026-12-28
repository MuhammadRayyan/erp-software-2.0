import { PageHeader } from "@/components/page-header";
import { hasPermission } from "@/core/permissions/module-access";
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
      <PageHeader title="Settings" />
      <SettingsHubClient
        businessId={businessId}
        vatRegistered={tax.vatRegistered}
        isSuperAdmin={Boolean(user.isSuperAdmin)}
        isAdmin={access.membership.role === "administrator"}
        canBackUp={hasPermission(access.capabilities, "settings", "backup")}
        modules={access.modules}
        features={access.features}
        initialQuery={queryParams.q}
      />
    </div>
  );
}
