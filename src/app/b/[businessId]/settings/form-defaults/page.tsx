import { requireModule } from "@/core/permissions/require-module";
import { SettingsShell } from "@/components/settings-shell";
import { settingsWayBack } from "@/modules/shared/page-title";
import { SettingsTabs } from "@/components/settings-tabs";
import { listPaymentTerms } from "@/modules/payment-terms/payment-terms-service";
import { PaymentTermsManager } from "@/modules/payment-terms/components/payment-terms-manager";
import { listUnitsOfMeasure } from "@/modules/units-of-measure/uom-service";
import { eInvoicingOn } from "@/modules/einvoicing/settings-service";
import { UomManager } from "@/modules/units-of-measure/components/uom-manager";
import { keepsStock } from "@/modules/inventory/stock-use";
import { FormDefaultsSection } from "../_sections/form-defaults";
import { NumberingSection } from "../_sections/numbering";
import { listTermsSectionSettings } from "@/modules/document-sections/terms-settings-service";
import { TermsSettingsManager } from "@/modules/document-sections/components/terms-settings-manager";
import { BillReadingSettings } from "@/modules/bill-scans/bill-reading-settings";
import { getBillReadingSettings } from "@/modules/bill-scans/bill-scan-service";
import { OptionalFieldsSettings } from "@/modules/form-defaults/optional-fields-settings";
import { getOptionalFieldsAsTickBoxes } from "@/modules/form-defaults/optional-fields-service";

export const metadata = { title: "Document defaults" };

export default async function DocumentDefaultsPage({ params }: { params: Promise<{ businessId: string }> }) {
  const { businessId } = await params;
  const { user, access } = await requireModule(businessId, "settings");

  return (
    <SettingsShell
      businessId={businessId}
      {...await settingsWayBack(businessId)}
      title="Document defaults"
    >
      <SettingsTabs
        ariaLabel="Document defaults sections"
        tabs={[
          {
            value: "forms",
            label: "Form defaults",
            content: (
              <div className="space-y-5">
                <OptionalFieldsSettings businessId={businessId} enabled={getOptionalFieldsAsTickBoxes(businessId, user.id)} />
                <FormDefaultsSection businessId={businessId} showStock={keepsStock(businessId, user.id)} />
              </div>
            ),
          },
          { value: "numbering", label: "Numbering", content: <NumberingSection businessId={businessId} userId={user.id} /> },
          {
            value: "payment-terms",
            label: "Payment terms",
            content: <PaymentTermsManager businessId={businessId} terms={listPaymentTerms(businessId, user.id)} />,
          },
          {
            value: "terms",
            label: "Terms & conditions",
            content: <TermsSettingsManager businessId={businessId} sections={listTermsSectionSettings(businessId, user.id)} />,
          },
          {
            value: "units",
            label: "Units of measure",
            content: <UomManager businessId={businessId} units={listUnitsOfMeasure(businessId, user.id)} eInvoicing={eInvoicingOn(businessId, user.id)} />,
          },
          // Left out while the platform admin has bill scanning off for the account, or the server has no reader key.
          ...(access.features["purchases.bill_scanning"]
            ? [
                {
                  value: "bill-reading",
                  label: "Bill reading",
                  content: <BillReadingSettings businessId={businessId} enabled={getBillReadingSettings(businessId, user.id).enabled} />,
                },
              ]
            : []),
        ]}
      />
    </SettingsShell>
  );
}
