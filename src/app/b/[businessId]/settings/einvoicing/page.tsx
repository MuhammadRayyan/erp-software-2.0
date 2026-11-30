import { requireModule } from "@/core/permissions/require-module";
import { SettingsShell } from "@/components/settings-shell";
import { Badge } from "@/components/ui/badge";
import { listPaymentBankAccounts } from "@/modules/banking/bank-account-service";
import { getEInvoiceSettingsOverview } from "@/modules/einvoicing/einvoice-service";
import { EInvoiceSettingsForm } from "@/modules/einvoicing/ui/settings-form";
import { MOCK_SCENARIOS } from "@/modules/einvoicing/providers/mock";

export const metadata = { title: "E-invoicing" };

export default async function EInvoicingSettingsPage({ params }: { params: Promise<{ businessId: string }> }) {
  const { businessId } = await params;
  const { user } = await requireModule(businessId, "einvoicing");
  const overview = getEInvoiceSettingsOverview(businessId, user.id);
  const { settings } = overview;
  const active = settings.enabled && settings.aspEnvironment !== "disabled";
  return (
    <SettingsShell
      businessId={businessId}
      title={<div className="flex items-center gap-3"><span>E-invoicing</span><Badge tone={active ? "success" : "neutral"}>{active ? `On · ${settings.aspEnvironment}` : "Off"}</Badge></div>}
      description="UAE e-invoicing (PINT AE 1.0.4): which provider receives your sales invoices and credit notes, how they are submitted, and the e-invoice-only details of your business. Your name, address and TRN come from the business profile and VAT settings."
    >
      <EInvoiceSettingsForm
        businessId={businessId}
        canConfigure={overview.canConfigure}
        initial={{
          enabled: settings.enabled,
          aspEnvironment: settings.aspEnvironment === "mock" ? "mock" : "disabled",
          submissionMode: settings.submissionMode,
          mockScenario: typeof settings.aspConfig.mockScenario === "string" ? settings.aspConfig.mockScenario : "accepted",
          legalRegistrationType: settings.legalRegistrationType ?? "",
          legalRegistrationAuthority: settings.legalRegistrationAuthority ?? "",
          defaultPaymentMeansCode: settings.defaultPaymentMeansCode ?? "",
          defaultPaymentBankAccountId: settings.defaultPaymentBankAccountId ?? "",
          endpointIdentifier: settings.endpointIdentifier ?? "",
        }}
        seller={overview.seller}
        vatRegistered={overview.vatRegistered}
        sellerIssues={overview.sellerIssues}
        validatorInstalled={overview.validatorInstalled}
        counts={overview.counts}
        bankAccounts={listPaymentBankAccounts(businessId, user.id)}
        mockScenarios={MOCK_SCENARIOS.map((scenario) => ({ ...scenario }))}
      />
    </SettingsShell>
  );
}
