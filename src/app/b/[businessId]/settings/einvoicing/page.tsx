import { requireModule } from "@/core/permissions/require-module";
import { SettingsShell } from "@/components/settings-shell";
import { settingsWayBack } from "@/modules/shared/page-title";
import { Badge } from "@/components/ui/badge";
import { eInvoicingOn } from "@/modules/einvoicing/settings-service";
import { EInvoicingSettingsSection } from "../_sections/einvoicing-settings";

export const metadata = { title: "E-invoicing" };

/** Open to people who can use e-invoicing, also without the other settings. */
export default async function EInvoicingSettingsPage({ params }: { params: Promise<{ businessId: string }> }) {
  const { businessId } = await params;
  const { user } = await requireModule(businessId, "einvoicing");
  const active = eInvoicingOn(businessId, user.id);
  return (
    <SettingsShell
      businessId={businessId}
      {...await settingsWayBack(businessId)}
      title={
        <div className="flex items-center gap-3">
          <span>E-invoicing</span>
          <Badge tone={active ? "success" : "neutral"}>{active ? "On" : "Off"}</Badge>
        </div>
      }
    >
      <EInvoicingSettingsSection businessId={businessId} userId={user.id} />
    </SettingsShell>
  );
}
