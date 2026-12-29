import { getBusinessTodayIso } from "@/core/format";
import { listPaymentBankAccounts } from "@/modules/banking/bank-account-service";
import { getEInvoiceSettingsOverview } from "@/modules/einvoicing/einvoice-service";
import { EInvoiceSettingsForm } from "@/modules/einvoicing/ui/settings-form";
import { MOCK_SCENARIOS } from "@/modules/einvoicing/providers/mock";

export function eInvoicingActive(businessId: string, userId: string) {
  const { settings } = getEInvoiceSettingsOverview(businessId, userId);
  return { active: settings.enabled && settings.aspEnvironment !== "disabled", environment: settings.aspEnvironment };
}

/** E-invoicing provider, submission mode and e-invoice-only business details. */
export function EInvoicingSettingsSection({ businessId, userId }: { businessId: string; userId: string }) {
  const overview = getEInvoiceSettingsOverview(businessId, userId);
  const { settings } = overview;
  return (
    <EInvoiceSettingsForm
      businessId={businessId}
      canConfigure={overview.canConfigure}
      initial={{
        enabled: settings.enabled,
        aspEnvironment: settings.aspEnvironment === "mock" ? "mock" : "disabled",
        submissionMode: settings.submissionMode,
        startDate: settings.startDate ?? (settings.enabled ? "" : getBusinessTodayIso()),
        mockScenario: typeof settings.aspConfig.mockScenario === "string" ? settings.aspConfig.mockScenario : "accepted",
        legalRegistrationType: settings.legalRegistrationType ?? "",
        legalRegistrationAuthority: settings.legalRegistrationAuthority ?? "",
        defaultPaymentMeansCode: settings.defaultPaymentMeansCode ?? "",
        defaultPaymentBankAccountId: settings.defaultPaymentBankAccountId ?? "",
        endpointIdentifier: settings.endpointIdentifier ?? "",
        sellerTin: settings.sellerTin ?? "",
      }}
      seller={overview.seller}
      vatRegistered={overview.vatRegistered}
      vatAnswered={overview.vatAnswered}
      sellerIssues={overview.sellerIssues}
      validatorInstalled={overview.validatorInstalled}
      counts={overview.counts}
      bankAccounts={listPaymentBankAccounts(businessId, userId)}
      mockScenarios={MOCK_SCENARIOS.map((scenario) => ({ ...scenario }))}
    />
  );
}
