import { requireModule } from "@/core/permissions/require-module";
import { SettingsShell } from "@/components/settings-shell";
import { settingsWayBack } from "@/modules/shared/page-title";
import { listTermsSectionSettings } from "@/modules/document-sections/terms-settings-service";
import { TermsSettingsManager } from "@/modules/document-sections/components/terms-settings-manager";

export const metadata = { title: "Terms & conditions" };

export default async function TermsPage({ params }: { params: Promise<{ businessId: string }> }) {
  const { businessId } = await params;
  const { user } = await requireModule(businessId, "settings");
  return (
    <SettingsShell businessId={businessId} {...await settingsWayBack(businessId)} title="Terms & conditions">
      <TermsSettingsManager businessId={businessId} sections={listTermsSectionSettings(businessId, user.id)} />
    </SettingsShell>
  );
}
