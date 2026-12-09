import { notFound } from "next/navigation";
import { requireModule } from "@/core/permissions/require-module";
import { SettingsShell } from "@/components/settings-shell";
import { getFormDefaults, isFormType } from "@/modules/form-defaults/form-defaults-service";
import { FormDefaultsEditor } from "@/modules/form-defaults/form-defaults-editor";

const FORM_LABELS: Record<string, string> = {
  "sales-quote": "Sales quote",
  "sales-order": "Sales order",
  "sales-invoice": "Sales invoice",
  "sales-credit-note": "Sales credit note",
  "delivery-note": "Delivery note",
  "purchase-quote": "Purchase quote",
  "purchase-order": "Purchase order",
  "purchase-invoice": "Purchase invoice",
  "debit-note": "Debit note",
  "goods-receipt": "Goods receipt",
  "stock-adjustment": "Stock adjustment",
};

export default async function FormDefaultsDetailPage({
  params,
}: {
  params: Promise<{ businessId: string; formId: string }>;
}) {
  const { businessId, formId } = await params;
  const { user } = await requireModule(businessId, "settings");
  if (!isFormType(formId)) notFound();

  const initial = getFormDefaults(businessId, user.id, formId);
  const label = FORM_LABELS[formId] ?? formId;

  return (
    <SettingsShell
      businessId={businessId}
      title={`${label} Defaults`}
      description={`Configure the default fields and layout that appear when creating a new ${label.toLowerCase()}.`}
      maxWidth="max-w-4xl"
      backHref={`/b/${businessId}/settings/form-defaults`}
      backLabel="Form defaults"
    >
      <FormDefaultsEditor businessId={businessId} formType={formId} initial={initial} />
    </SettingsShell>
  );
}
