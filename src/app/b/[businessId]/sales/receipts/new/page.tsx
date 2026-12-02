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
  const customers = listCustomers(businessId, user.id);
  const outstanding = listInvoices(businessId, user.id).filter(
    (invoice) => invoice.documentStatus === "posted" && invoice.balanceMinor > 0,
  );
  const selected = outstanding.find((invoice) => invoice.id === query.invoiceId);
  const bankAccounts = getBankAccountOptions(businessId, user.id);
  const currencySettings = getCurrencySettings(businessId, user.id);
  const currencyMinorUnits = new Map(currencySettings.currencies.map((currency) => [currency.code, currency.minor_unit]));
  const customerId = selected?.customerId ?? query.customerId ?? "";
  const invoiceId = selected?.id ?? "";
  const today = getBusinessTodayIso();

  return (
    <div className="page-container">
      <Link href={invoiceId ? `/b/${businessId}/sales/invoices/${invoiceId}` : `/b/${businessId}/sales/invoices`} className="mb-5 inline-flex items-center gap-1.5 text-[13px] text-muted-foreground hover:text-foreground">
        <ArrowLeft className="size-4" /> {selected?.invoiceNumber ?? "Sales Invoices"}
      </Link>
      <div className="mb-7">
        <NoticeToast key={query.fresh ?? query.notice} message={query.notice} />
        <h1 className="page-title">Record Receipt</h1>
        <p className="page-description">Allocate customer payments across multiple open invoices, or record an unallocated advance retainer deposit.</p>
      </div>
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
          currencyCode: selected?.currencyCode ?? access.business.currency,
          exchangeRateToBase: selected?.currencyCode && selected.currencyCode !== access.business.currency ? "" : "1",
          exchangeRateDate: selected?.currencyCode && selected.currencyCode !== access.business.currency ? "" : (query.date || today),
          exchangeRateSource: selected?.currencyCode && selected.currencyCode !== access.business.currency ? "" : "Base",
          reference: query.reference || "",
          description: query.description || "",
        }}
      />
    </div>
  );
}
