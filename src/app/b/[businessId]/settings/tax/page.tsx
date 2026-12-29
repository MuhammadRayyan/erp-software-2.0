import { VatQuestion } from "@/modules/tax/vat-question";
import { Badge } from "@/components/ui/badge";
import { Callout } from "@/components/ui/callout";
import { SettingsShell } from "@/components/settings-shell";
import { settingsWayBack } from "@/modules/shared/page-title";
import { SettingsTabs, type SettingsTab } from "@/components/settings-tabs";
import { formatDate } from "@/core/format";
import { requireModule } from "@/core/permissions/require-module";
import { hasActionPermission } from "@/core/permissions/permissions";
import { TaxCodeManager } from "@/modules/accounting/components/tax-code-manager";
import { listAccounts } from "@/modules/accounting/services/account-service";
import { listTaxCodes } from "@/modules/accounting/services/tax-code-service";
import { TaxSettingsForm } from "@/modules/tax/tax-settings-form";
import { getTaxSettings } from "@/modules/tax/tax-settings-service";
import { EInvoicingSettingsSection, eInvoicingActive } from "../_sections/einvoicing-settings";

export const metadata = { title: "Tax" };

export default async function TaxSettingsPage({ params }: { params: Promise<{ businessId: string }> }) {
  const { businessId } = await params;
  const { user, access } = await requireModule(businessId, "settings");
  const settings = getTaxSettings(businessId, user.id);
  const accounts = listAccounts(businessId, user.id).filter((account) => account.isActive);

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
          taxCodes={listTaxCodes(businessId, user.id)}
          liabilityAccounts={accounts.filter((account) => account.type === "liability")}
          assetAccounts={accounts.filter((account) => account.type === "asset")}
        />
      ),
    },
  ];

  if (hasActionPermission(businessId, user.id, "einvoicing", "view")) {
    const { active } = eInvoicingActive(businessId, user.id);
    tabs.push({
      value: "einvoicing",
      label: (
        <>
          E-invoicing
          <span className={active ? "size-1.5 rounded-full bg-success" : "size-1.5 rounded-full bg-muted-foreground/40"} aria-label={active ? "On" : "Off"} />
        </>
      ),
      content: <EInvoicingSettingsSection businessId={businessId} userId={user.id} />,
    });
  }

  return (
    <SettingsShell
      businessId={businessId}
      {...await settingsWayBack(businessId)}
      title={
        <div className="flex items-center gap-3">
          <span>Tax</span>
          <Badge tone={settings.vatRegistered ? "success" : "neutral"} className="text-xs">
            {settings.vatRegistered ? "VAT registered" : "Not VAT registered"}
          </Badge>
        </div>
      }
    >
      <SettingsTabs ariaLabel="Tax sections" tabs={tabs} />
    </SettingsShell>
  );
}
