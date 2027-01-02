import { requireModule } from "@/core/permissions/require-module";
import { SettingsShell } from "@/components/settings-shell";
import { settingsWayBack } from "@/modules/shared/page-title";
import { getExpenseAccountOptions, getSalesAccountOptions } from "@/modules/accounting/services/account-service";
import { getActiveTaxCodes } from "@/modules/accounting/services/tax-code-service";
import { BillReadingSettings } from "@/modules/bill-scans/bill-reading-settings";
import { getBillReadingSettings } from "@/modules/bill-scans/bill-scan-service";
import { DefaultsForm } from "@/modules/form-defaults/defaults-form";
import { getOptionalFieldsAsTickBoxes } from "@/modules/form-defaults/optional-fields-service";
import { OptionalFieldsSettings } from "@/modules/form-defaults/optional-fields-settings";
import { getSideDefaults } from "@/modules/form-defaults/side-defaults-service";
import { keepsStock } from "@/modules/inventory/stock-use";
import { listPaymentTerms } from "@/modules/payment-terms/payment-terms-service";
import { taxCodeUsableFor } from "@/modules/tax/uae-vat-config";
import { redirectMovedTab } from "../_lib/redirect-to-tab";

export const metadata = { title: "Defaults" };

export default async function DefaultsPage({ params, searchParams }: { params: Promise<{ businessId: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  await redirectMovedTab(params, searchParams, { numbering: "numbering", "payment-terms": "payment-terms", terms: "terms", units: "units-of-measure" });
  const { businessId } = await params;
  const { user, access } = await requireModule(businessId, "settings");

  const option = ({ id, name }: { id: string; name: string }) => ({ value: id, label: name });
  const codes = getActiveTaxCodes(businessId, user.id);
  const taxCodes = (side: "sales" | "purchases") => codes.filter((code) => taxCodeUsableFor(code, side)).map(option);
  const paymentTerms = listPaymentTerms(businessId, user.id).filter((term) => term.is_active).map(option);

  return (
    <SettingsShell businessId={businessId} {...await settingsWayBack(businessId)} title="Defaults">
      <DefaultsForm
        businessId={businessId}
        initial={{ sales: getSideDefaults(businessId, user.id, "sales"), purchases: getSideDefaults(businessId, user.id, "purchases") }}
        options={{
          sales: { taxCodes: taxCodes("sales"), accounts: getSalesAccountOptions(businessId, user.id).map(option), paymentTerms },
          purchases: { taxCodes: taxCodes("purchases"), accounts: getExpenseAccountOptions(businessId, user.id).map(option), paymentTerms },
        }}
        showStock={keepsStock(businessId, user.id)}
        // Left out while the platform admin has bill scanning off for the account.
        billReading={access.features["purchases.bill_scanning"] ? <BillReadingSettings businessId={businessId} enabled={getBillReadingSettings(businessId, user.id).enabled} /> : null}
      />
      <OptionalFieldsSettings businessId={businessId} enabled={getOptionalFieldsAsTickBoxes(businessId, user.id)} />
    </SettingsShell>
  );
}
