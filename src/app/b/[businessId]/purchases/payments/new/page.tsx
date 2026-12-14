import { PageHeader } from "@/components/page-header";
import Link from "@/components/ui/link";
import { ArrowLeft } from "lucide-react";
import { requireModule } from "@/core/permissions/require-module";
import { minorToCurrencyInput } from "@/modules/currency/conversion";
import { getCurrencySettings } from "@/modules/currency/exchange-rate";
import { getBankAccountOptions } from "@/modules/accounting/services/account-service";
import { listPurchaseInvoices } from "@/modules/purchase-invoices/purchase-invoice-service";
import { SupplierPaymentForm } from "@/modules/supplier-payments/supplier-payment-form";
import { listActiveSuppliers } from "@/modules/suppliers/supplier-service";
import { NoticeToast } from "@/components/notice-toast";
import { getBusinessTodayIso } from "@/core/format";
import { getPurchaseProforma } from "@/modules/purchase-proformas/proforma-service";

export default async function NewSupplierPaymentPage({
  params,
  searchParams,
}: {
  params: Promise<{ businessId: string }>;
  searchParams: Promise<{
    invoiceId?: string;
    supplierId?: string;
    /** An advance paid against a supplier pro forma: the payment names it. */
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
  const { user, access } = await requireModule(businessId, "purchases");
  const suppliers = listActiveSuppliers(businessId, user.id);
  const outstanding = listPurchaseInvoices(businessId, user.id, { status: "payment:open" }).filter(
    (invoice) => invoice.document_status === "posted" && invoice.balanceMinor > 0,
  );
  const selected = outstanding.find((invoice) => invoice.id === query.invoiceId);
  const proforma = !selected && query.proformaId ? getPurchaseProforma(businessId, user.id, query.proformaId)?.proforma : undefined;
  const asked = proforma && (proforma.documentStatus === "sent" || proforma.documentStatus === "invoiced") ? proforma : undefined;
  const bankAccounts = getBankAccountOptions(businessId, user.id);
  const settings = getCurrencySettings(businessId, user.id);
  const minorUnits = new Map(settings.currencies.map((currency) => [currency.code, currency.minor_unit]));
  const supplierId = selected?.supplier_id ?? asked?.supplierId ?? query.supplierId ?? "";
  const currencyCode = selected?.currency_code ?? asked?.currencyCode ?? access.business.currency;
  const foreign = currencyCode !== access.business.currency;
  const invoiceId = selected?.id ?? "";
  const date = getBusinessTodayIso();

  return (
    <div className="page-container">
      <Link
        href={invoiceId ? `/b/${businessId}/purchases/invoices/${invoiceId}` : asked ? `/b/${businessId}/purchases/proformas/${asked.id}` : `/b/${businessId}/purchases/invoices`}
        className="mb-5 inline-flex items-center gap-1.5 text-[13px] text-muted-foreground hover:text-foreground"
      >
        <ArrowLeft className="size-4" /> {selected?.internal_number ?? asked?.proformaNumber ?? "Purchase invoices"}
      </Link>
      <NoticeToast key={query.fresh ?? query.notice} message={query.notice} />
      <PageHeader title="Record supplier payment" />
      <SupplierPaymentForm
        key={query.fresh ?? "new"}
        businessId={businessId}
        currency={access.business.currency}
        currencies={settings.currencies
            .filter((currency) => currency.is_active)
          .map((currency) => ({ code: currency.code, name: currency.name, minorUnit: currency.minor_unit }))}
        rates={settings.rates.map((rate) => ({
          id: rate.id,
          currencyCode: rate.currency_code,
          rateDate: rate.rate_date,
          rateToBase: rate.rate_to_base,
          source: rate.source,
          sourceReference: rate.source_reference,
        }))}
        suppliers={suppliers.map(({ id, name }) => ({ id, name }))}
        invoices={outstanding.map((invoice) => ({
          id: invoice.id,
          internalNumber: invoice.internal_number,
          supplierId: invoice.supplier_id,
          invoiceDate: invoice.invoice_date,
          dueDate: invoice.due_date,
          totalMinor: invoice.total_minor,
          balanceMinor: invoice.balanceMinor,
          currencyCode: invoice.currency_code,
          minorUnit: minorUnits.get(invoice.currency_code) ?? 2,
          note: [invoice.supplier_invoice_number ? `Supplier inv. ${invoice.supplier_invoice_number}` : "", invoice.order_number ?? ""].filter(Boolean).join(" · ") || undefined,
        }))}
        bankAccounts={bankAccounts.map(({ id, name, currencyCode }) => ({ id, name, currencyCode: currencyCode === access.business.currency ? null : currencyCode }))}
        initial={{
          supplierId,
          purchaseInvoiceId: invoiceId,
          date: query.date || date,
          bankAccountId: query.bankAccountId || (bankAccounts[0]?.id ?? ""),
          amount: selected
            ? minorToCurrencyInput(selected.balanceMinor, minorUnits.get(selected.currency_code) ?? 2)
            : query.amount || "",
          reference: query.reference || asked?.reference || "",
          description: query.description || (asked ? `Advance – ${asked.proformaNumber}` : ""),
          currencyCode,
          exchangeRateToBase: foreign ? "" : "1",
          exchangeRateDate: foreign ? "" : (query.date || date),
          exchangeRateSource: foreign ? "" : "Base",
          purchaseProformaId: asked?.id ?? "",
        }}
      />
    </div>
  );
}
