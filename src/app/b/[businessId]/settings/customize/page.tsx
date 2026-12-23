import { SettingsShell } from "@/components/settings-shell";
import { hasActionPermission } from "@/core/permissions/permissions";
import { requireModule } from "@/core/permissions/require-module";
import { getNavCustomization } from "@/modules/preferences/nav-customization-service";
import { NavCustomizationForm } from "@/modules/preferences/nav-customization-form";

export const metadata = {
  title: "Customize navigation - Settings",
};

export default async function CustomizeNavigationPage({
  params,
}: {
  params: Promise<{ businessId: string }>;
}) {
  const { businessId } = await params;
  const { user } = await requireModule(businessId, "settings");
  const customization = getNavCustomization(businessId, user.id);
  const canEdit = hasActionPermission(businessId, user.id, "settings", "edit");

  return (
    <SettingsShell
      businessId={businessId}
      title="Customize menu"
      maxWidth="max-w-5xl"
    >
      <NavCustomizationForm
        businessId={businessId}
        initial={customization}
        canEdit={canEdit}
      />
    </SettingsShell>
  );
}
