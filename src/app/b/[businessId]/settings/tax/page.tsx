import { VatQuestion } from "@/modules/tax/vat-question";
import { Badge } from "@/components/ui/badge";
import { Callout } from "@/components/ui/callout";
import { SettingsShell } from "@/components/settings-shell";
import { settingsWayBack } from "@/modules/shared/page-title";
import { SettingsTabs, type SettingsTab } from "@/components/settings-tabs";
import { formatDate } from "@/core/format";
import { requireModule } from "@/core/permissions/require-module";
import { TaxCodeManager } from "@/modules/accounting/components/tax-code-manager";
import { getTaxCodeAccounts, listTaxCodes } from "@/modules/accounting/services/tax-code-service";
import { TaxSettingsForm } from "@/modules/tax/tax-settings-form";
import { getTaxSettings } from "@/modules/tax/tax-settings-service";
import { eInvoicingOn } from "@/modules/einvoicing/settings-service";
import { redirectMovedTab } from "../_lib/redirect-to-tab";

export const metadata = { title: "VAT" };

export default async function TaxSettingsPage({ params, searchParams }: { params: Promise<{ businessId: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  await redirectMovedTab(params, searchParams, { einvoicing: "einvoicing" });
  const { businessId } = await params;
  const { user, access } = await requireModule(businessId, "settings");
  const settings = getTaxSettings(businessId, user.id);

  const tabs: SettingsTab[] = [
    {
      value: "vat",
      label: "VAT registration",
      content: (
        <div className="space-y-5">
          {settings.taxLockDate && (
            <Callout tone="warning">
              VAT transactions are locked up to <strong>{formatDate(settings.taxLockDate)}</strong>.
            </Callout>
          )}
          <VatQuestion businessId={businessId} userId={user.id} onTaxPage />
          <TaxSettingsForm
            businessId={businessId}
            isAdmin={access.membership.role === "administrator"}
            initial={{
              vatRegistered: settings.vatRegistered,
              trn: settings.trn ?? "",
              vatRegistrationEffectiveDate: settings.vatRegistrationEffectiveDate ?? "",
              vatDeregistrationDate: settings.vatDeregistrationDate ?? "",
              defaultSupplyEmirate: settings.defaultSupplyEmirate as
                | ""
                | "abu_dhabi"
                | "dubai"
                | "sharjah"
                | "ajman"
                | "umm_al_quwain"
                | "ras_al_khaimah"
                | "fujairah",
            }}
          />
        </div>
      ),
    },
    {
      value: "codes",
      label: "Tax codes",
      content: (
        <TaxCodeManager
          businessId={businessId}
          eInvoicing={eInvoicingOn(businessId, user.id)}
          taxCodes={listTaxCodes(businessId, user.id)}
          accounts={getTaxCodeAccounts(businessId, user.id)}
        />
      ),
    },
  ];

  return (
    <SettingsShell
      businessId={businessId}
      {...await settingsWayBack(businessId)}
      title={
        <div className="flex items-center gap-3">
          <span>VAT</span>
          <Badge tone={settings.vatRegistered ? "success" : "neutral"} className="text-xs">
            {settings.vatRegistered ? "VAT registered" : "Not VAT registered"}
          </Badge>
        </div>
      }
    >
      <SettingsTabs ariaLabel="VAT sections" tabs={tabs} />
    </SettingsShell>
  );
}
