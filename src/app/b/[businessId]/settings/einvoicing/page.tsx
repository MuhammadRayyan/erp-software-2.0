import { requireModule } from "@/core/permissions/require-module";
import { hasActionPermission } from "@/core/permissions/permissions";
import { SettingsShell } from "@/components/settings-shell";
import { settingsWayBack } from "@/modules/shared/page-title";
import { Badge } from "@/components/ui/badge";
import { eInvoicingOn } from "@/modules/einvoicing/settings-service";
import { EInvoicingSettingsSection } from "../_sections/einvoicing-settings";
import { redirectToSettingsTab } from "../_lib/redirect-to-tab";

export const metadata = { title: "E-invoicing" };

/**
 * E-invoicing settings are a tab of Tax. People who can use e-invoicing but
 * not other settings keep this standalone page.
 */
export default async function EInvoicingSettingsPage({ params, searchParams }: { params: Promise<{ businessId: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const { businessId } = await params;
  const { user } = await requireModule(businessId, "einvoicing");
  if (hasActionPermission(businessId, user.id, "settings", "view")) {
    return redirectToSettingsTab(params, "tax", "einvoicing", searchParams);
  }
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
