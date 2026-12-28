import { PageHeader } from "@/components/page-header";
import Link from "@/components/ui/link";
import { ArrowLeft } from "lucide-react";
import { requireModule } from "@/core/permissions/require-module";
import { minorToCurrencyInput } from "@/modules/currency/conversion";
import { SupplierPaymentForm } from "@/modules/supplier-payments/supplier-payment-form";
import { getSupplierPaymentFormData } from "@/modules/supplier-payments/supplier-payment-form-data";
import { NoticeToast } from "@/components/notice-toast";
import { getBusinessTodayIso } from "@/core/format";

export default async function NewSupplierPaymentPage({
  params,
  searchParams,
}: {
  params: Promise<{ businessId: string }>;
  searchParams: Promise<{
    invoiceId?: string;
    supplierId?: string;
    bankAccountId?: string;
    amount?: string;
    date?: string;
    reference?: string;
    description?: string;
    notice?: string;
    fresh?: string;
  }>;
}) {
  const { businessId } = await params;
  const query = await searchParams;
  const { user, access } = await requireModule(businessId, "purchases");
  const { minorUnitOf, ...form } = getSupplierPaymentFormData(businessId, user.id, access.business.currency);
  const selected = form.invoices.find((invoice) => invoice.id === query.invoiceId);
  const supplierId = selected?.supplierId ?? query.supplierId ?? "";
  // A foreign-currency account only settles its own currency, so the form starts in it.
  const currencyCode = selected?.currencyCode ?? form.bankAccounts.find((account) => account.id === query.bankAccountId)?.currencyCode ?? access.business.currency;
  const foreign = currencyCode !== access.business.currency;
  const invoiceId = selected?.id ?? "";
  const date = getBusinessTodayIso();

  return (
    <div className="page-container">
      <Link
        href={invoiceId ? `/b/${businessId}/purchases/invoices/${invoiceId}` : `/b/${businessId}/purchases/invoices`}
        className="mb-5 inline-flex items-center gap-1.5 text-[13px] text-muted-foreground hover:text-foreground"
      >
        <ArrowLeft className="size-4" /> {selected?.internalNumber ?? "Purchase invoices"}
      </Link>
      <NoticeToast key={query.fresh ?? query.notice} message={query.notice} />
      <PageHeader title="Record payment" />
      <SupplierPaymentForm
        key={query.fresh ?? "new"}
        businessId={businessId}
        {...form}
        initial={{
          supplierId,
          purchaseInvoiceId: invoiceId,
          date: query.date || date,
          bankAccountId: query.bankAccountId || (form.bankAccounts[0]?.id ?? ""),
          amount: selected
            ? minorToCurrencyInput(selected.balanceMinor, minorUnitOf(selected.currencyCode))
            : query.amount || "",
          reference: query.reference || "",
          description: query.description || "",
          currencyCode,
          exchangeRateToBase: foreign ? "" : "1",
          exchangeRateDate: foreign ? "" : (query.date || date),
          exchangeRateSource: foreign ? "" : "Base",
        }}
      />
    </div>
  );
}
