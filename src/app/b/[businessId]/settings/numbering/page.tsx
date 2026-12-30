import { requireModule } from "@/core/permissions/require-module";
import { SettingsShell } from "@/components/settings-shell";
import { settingsWayBack } from "@/modules/shared/page-title";
import { NumberingSection } from "../_sections/numbering";

export const metadata = { title: "Numbering" };

export default async function NumberingPage({ params }: { params: Promise<{ businessId: string }> }) {
  const { businessId } = await params;
  const { user } = await requireModule(businessId, "settings");
  return (
    <SettingsShell businessId={businessId} {...await settingsWayBack(businessId)} title="Numbering">
      <NumberingSection businessId={businessId} userId={user.id} />
    </SettingsShell>
  );
}
