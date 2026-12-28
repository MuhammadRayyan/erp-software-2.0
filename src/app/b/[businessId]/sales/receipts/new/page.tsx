import { PageHeader } from "@/components/page-header";
import Link from "@/components/ui/link";
import { ArrowLeft } from "lucide-react";
import { requireModule } from "@/core/permissions/require-module";
import { ReceiptForm } from "@/modules/receipts/receipt-form";
import { getReceiptFormData } from "@/modules/receipts/receipt-form-data";
import { minorToCurrencyInput } from "@/modules/currency/conversion";
import { NoticeToast } from "@/components/notice-toast";
import { getBusinessTodayIso } from "@/core/format";

export default async function NewReceiptPage({
  params,
  searchParams,
}: {
  params: Promise<{ businessId: string }>;
  searchParams: Promise<{
    invoiceId?: string;
    customerId?: string;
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
  const { user, access } = await requireModule(businessId, "sales");
  const { minorUnitOf, ...form } = getReceiptFormData(businessId, user.id, access.business.currency);
  const selected = form.invoices.find((invoice) => invoice.id === query.invoiceId);
  const customerId = selected?.customerId ?? query.customerId ?? "";
  // A foreign-currency account only settles its own currency, so the form starts in it.
  const currencyCode = selected?.currencyCode ?? form.bankAccounts.find((account) => account.id === query.bankAccountId)?.currencyCode ?? access.business.currency;
  const foreign = currencyCode !== access.business.currency;
  const invoiceId = selected?.id ?? "";
  const today = getBusinessTodayIso();

  return (
    <div className="page-container">
      <Link href={invoiceId ? `/b/${businessId}/sales/invoices/${invoiceId}` : `/b/${businessId}/sales/receipts`} className="mb-5 inline-flex items-center gap-1.5 text-[13px] text-muted-foreground hover:text-foreground">
        <ArrowLeft className="size-4" /> {selected?.invoiceNumber ?? "Receipts"}
      </Link>
      <NoticeToast key={query.fresh ?? query.notice} message={query.notice} />
      <PageHeader title="Record receipt" />
      <ReceiptForm
        key={query.fresh ?? "new"}
        businessId={businessId}
        {...form}
        initial={{
          customerId,
          invoiceId,
          date: query.date || today,
          bankAccountId: query.bankAccountId || (form.bankAccounts[0]?.id ?? ""),
          amount: selected
            ? minorToCurrencyInput(selected.balanceMinor, minorUnitOf(selected.currencyCode))
            : query.amount || "",
          currencyCode,
          exchangeRateToBase: foreign ? "" : "1",
          exchangeRateDate: foreign ? "" : (query.date || today),
          exchangeRateSource: foreign ? "" : "Base",
          reference: query.reference || "",
          description: query.description || "",
        }}
      />
    </div>
  );
}
