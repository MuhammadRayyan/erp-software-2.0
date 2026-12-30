import { requireModule } from "@/core/permissions/require-module";
import { SettingsShell } from "@/components/settings-shell";
import { settingsWayBack } from "@/modules/shared/page-title";
import { listUnitsOfMeasure } from "@/modules/units-of-measure/uom-service";
import { eInvoicingOn } from "@/modules/einvoicing/settings-service";
import { UomManager } from "@/modules/units-of-measure/components/uom-manager";

export const metadata = { title: "Units" };

export default async function UnitsPage({ params }: { params: Promise<{ businessId: string }> }) {
  const { businessId } = await params;
  const { user } = await requireModule(businessId, "settings");
  return (
    <SettingsShell businessId={businessId} {...await settingsWayBack(businessId)} title="Units">
      <UomManager businessId={businessId} units={listUnitsOfMeasure(businessId, user.id)} eInvoicing={eInvoicingOn(businessId, user.id)} />
    </SettingsShell>
  );
}
