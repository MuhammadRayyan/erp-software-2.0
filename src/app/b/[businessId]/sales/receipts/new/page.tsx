import { PageHeader } from "@/components/page-header";
import Link from "@/components/ui/link";
import { ArrowLeft } from "lucide-react";
import { requireModule } from "@/core/permissions/require-module";
import { listCustomers } from "@/modules/customers/customer-service";
import { getBankAccountOptions } from "@/modules/accounting/services/account-service";
import { listInvoices } from "@/modules/sales-invoices/invoice-service";
import { ReceiptForm } from "@/modules/receipts/receipt-form";
import { getCurrencySettings } from "@/modules/currency/exchange-rate";
import { minorToCurrencyInput } from "@/modules/currency/conversion";
import { NoticeToast } from "@/components/notice-toast";
import { getBusinessTodayIso } from "@/core/format";
import { getSalesProforma } from "@/modules/sales-proformas/proforma-service";

export default async function NewReceiptPage({
  params,
  searchParams,
}: {
  params: Promise<{ businessId: string }>;
  searchParams: Promise<{
    invoiceId?: string;
    customerId?: string;
    /** An advance asked for with a pro forma invoice: the receipt names it. */
    proformaId?: string;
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
  const customers = listCustomers(businessId, user.id);
  const outstanding = listInvoices(businessId, user.id, { status: "payment:open" }).filter(
    (invoice) => invoice.documentStatus === "posted" && invoice.balanceMinor > 0,
  );
  const selected = outstanding.find((invoice) => invoice.id === query.invoiceId);
  const proforma = !selected && query.proformaId ? getSalesProforma(businessId, user.id, query.proformaId)?.proforma : undefined;
  const asked = proforma && (proforma.documentStatus === "sent" || proforma.documentStatus === "invoiced") ? proforma : undefined;
  const bankAccounts = getBankAccountOptions(businessId, user.id);
  const currencySettings = getCurrencySettings(businessId, user.id);
  const currencyMinorUnits = new Map(currencySettings.currencies.map((currency) => [currency.code, currency.minor_unit]));
  const customerId = selected?.customerId ?? asked?.customerId ?? query.customerId ?? "";
  const currencyCode = selected?.currencyCode ?? asked?.currencyCode ?? access.business.currency;
  const foreign = currencyCode !== access.business.currency;
  const invoiceId = selected?.id ?? "";
  const today = getBusinessTodayIso();

  return (
    <div className="page-container">
      <Link href={invoiceId ? `/b/${businessId}/sales/invoices/${invoiceId}` : asked ? `/b/${businessId}/sales/proformas/${asked.id}` : `/b/${businessId}/sales/receipts`} className="mb-5 inline-flex items-center gap-1.5 text-[13px] text-muted-foreground hover:text-foreground">
        <ArrowLeft className="size-4" /> {selected?.invoiceNumber ?? asked?.proformaNumber ?? "Receipts"}
      </Link>
      <NoticeToast key={query.fresh ?? query.notice} message={query.notice} />
      <PageHeader title="Record receipt" />
      <ReceiptForm
        key={query.fresh ?? "new"}
        businessId={businessId}
        currency={access.business.currency}
        currencies={currencySettings.currencies.filter((currency) => currency.is_active).map((currency) => ({ code: currency.code, name: currency.name, minorUnit: currency.minor_unit }))}
        rates={currencySettings.rates.map((rate) => ({ id: rate.id, currencyCode: rate.currency_code, rateDate: rate.rate_date, rateToBase: rate.rate_to_base, source: rate.source, sourceReference: rate.source_reference }))}
        customers={customers.map(({ id, name }) => ({ id, name }))}
        invoices={outstanding.map((invoice) => ({
          id: invoice.id,
          invoiceNumber: invoice.invoiceNumber,
          customerId: invoice.customerId,
          invoiceDate: invoice.invoiceDate,
          dueDate: invoice.dueDate,
          totalMinor: invoice.totalMinor,
          balanceMinor: invoice.balanceMinor,
          currencyCode: invoice.currencyCode,
          minorUnit: currencyMinorUnits.get(invoice.currencyCode) ?? 2,
          note: [invoice.reference ? `PO ${invoice.reference}` : "", invoice.orderNumber ?? ""].filter(Boolean).join(" · ") || undefined,
        }))}
        bankAccounts={bankAccounts.map(({ id, name, currencyCode }) => ({ id, name, currencyCode: currencyCode === access.business.currency ? null : currencyCode }))}
        initial={{
          customerId,
          invoiceId,
          date: query.date || today,
          bankAccountId: query.bankAccountId || (bankAccounts[0]?.id ?? ""),
          amount: selected
            ? minorToCurrencyInput(selected.balanceMinor, currencyMinorUnits.get(selected.currencyCode) ?? 2)
            : query.amount || "",
          currencyCode,
          exchangeRateToBase: foreign ? "" : "1",
          exchangeRateDate: foreign ? "" : (query.date || today),
          exchangeRateSource: foreign ? "" : "Base",
          reference: query.reference || asked?.reference || "",
          description: query.description || (asked ? `Advance – ${asked.proformaNumber}` : ""),
          salesProformaId: asked?.id ?? "",
        }}
      />
    </div>
  );
}
