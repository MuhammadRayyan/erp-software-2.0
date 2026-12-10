import { notFound } from "next/navigation";
import { requireModule } from "@/core/permissions/require-module";
import { SettingsShell } from "@/components/settings-shell";
import { getExpenseAccountOptions, getSalesAccountOptions } from "@/modules/accounting/services/account-service";
import { getActiveTaxCodes } from "@/modules/accounting/services/tax-code-service";
import { taxCodeUsableFor } from "@/modules/tax/uae-vat-config";
import { getFormDefaults, isFormType } from "@/modules/form-defaults/form-defaults-service";
import { FORM_DEFAULT_FIELDS } from "@/modules/form-defaults/form-default-fields";
import { FormDefaultsEditor } from "@/modules/form-defaults/form-defaults-editor";
import { listPaymentTerms } from "@/modules/payment-terms/payment-terms-service";

export default async function FormDefaultsDetailPage({
  params,
}: {
  params: Promise<{ businessId: string; formId: string }>;
}) {
  const { businessId, formId } = await params;
  const { user } = await requireModule(businessId, "settings");
  if (!isFormType(formId)) notFound();

  const fields = FORM_DEFAULT_FIELDS[formId];
  const direction = fields.prices?.taxDirection;
  const taxCodes = direction
    ? getActiveTaxCodes(businessId, user.id)
        .filter((code) => taxCodeUsableFor(code, direction))
        .map((code) => ({ value: code.id, label: code.name }))
    : [];
  const accounts = (
    fields.account === "sales"
      ? getSalesAccountOptions(businessId, user.id)
      : fields.account === "expense"
        ? getExpenseAccountOptions(businessId, user.id)
        : []
  ).map((account) => ({ value: account.id, label: account.name }));
  const paymentTerms = fields.paymentTerm
    ? listPaymentTerms(businessId, user.id)
        .filter((term) => term.is_active)
        .map((term) => ({ value: term.id, label: term.name }))
    : [];

  return (
    <SettingsShell
      businessId={businessId}
      title={`${fields.label} defaults`}
      maxWidth="max-w-4xl"
      backHref={`/b/${businessId}/settings/form-defaults`}
      backLabel="Document defaults"
    >
      <FormDefaultsEditor
        businessId={businessId}
        formType={formId}
        initial={getFormDefaults(businessId, user.id, formId)}
        options={{ taxCodes, accounts, paymentTerms }}
      />
    </SettingsShell>
  );
}
