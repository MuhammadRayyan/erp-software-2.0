import { requireModule } from "@/core/permissions/require-module";
import { SettingsShell } from "@/components/settings-shell";
import { settingsWayBack } from "@/modules/shared/page-title";
import { listPaymentTerms } from "@/modules/payment-terms/payment-terms-service";
import { PaymentTermsManager } from "@/modules/payment-terms/components/payment-terms-manager";

export const metadata = { title: "Payment terms" };

export default async function PaymentTermsPage({ params }: { params: Promise<{ businessId: string }> }) {
  const { businessId } = await params;
  const { user } = await requireModule(businessId, "settings");
  return (
    <SettingsShell businessId={businessId} {...await settingsWayBack(businessId)} title="Payment terms">
      <PaymentTermsManager businessId={businessId} terms={listPaymentTerms(businessId, user.id)} />
    </SettingsShell>
  );
}
