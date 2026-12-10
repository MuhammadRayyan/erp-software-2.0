import { PageHeader } from "@/components/page-header";
import { getTermsSectionOptions } from "@/modules/document-sections/terms-settings-service";
import Link from "@/components/ui/link";
import { ArrowLeft } from "lucide-react";
import { requireModule } from "@/core/permissions/require-module";
import { quantityMicrosToInput } from "@/modules/accounting/calculations/money";
import { getSalesAccountOptions } from "@/modules/accounting/services/account-service";
import { getActiveTaxCodes } from "@/modules/accounting/services/tax-code-service";
import { taxCodeUsableFor } from "@/modules/tax/uae-vat-config";
import { listCustomers } from "@/modules/customers/customer-service";
import { listProjectOptions } from "@/modules/projects/project-service";
import { CreditNoteForm } from "@/modules/sales-credit-notes/credit-note-form";
import { getInvoice, listInvoices } from "@/modules/sales-invoices/invoice-service";
import { getCreditableInvoiceAmount } from "@/modules/sales-credit-notes/credit-note-service";
import { minorToCurrencyInput } from "@/modules/currency/conversion";
import { getCurrencySettings } from "@/modules/currency/exchange-rate";
import { getFormDefaults } from "@/modules/form-defaults/form-defaults-service";
import { getBusinessTodayIso } from "@/core/format";
import { documentDiscountInputOf } from "@/modules/accounting/calculations/document-pricing";
import { getDocumentFormExtras, getLineCustomFieldsForForm } from "@/modules/documents/document-form-extras";

export default async function NewCreditNotePage({ params, searchParams }: { params: Promise<{ businessId: string }>; searchParams: Promise<{ invoiceId?: string; customerId?: string }> }) {
  const { businessId } = await params;
  const query = await searchParams;
  const { user, access } = await requireModule(businessId, "sales");
  const termsOptions = getTermsSectionOptions(businessId, user.id);
  const formDefaults = getFormDefaults(businessId, user.id, "sales-credit-note");
  const customers = listCustomers(businessId, user.id);
  // Paid invoices can be credited too: the part above the open balance becomes customer credit.
  const invoices = listInvoices(businessId, user.id, { status: "document:posted" })
    .filter((invoice) => invoice.documentStatus === "posted")
    .map((invoice) => ({ ...invoice, balanceMinor: getCreditableInvoiceAmount(businessId, user.id, invoice.id) }))
    .filter((invoice) => invoice.balanceMinor > 0);
  const source = query.invoiceId ? getInvoice(businessId, user.id, query.invoiceId) : null;
  const selected = source && source.invoice.documentStatus === "posted" && getCreditableInvoiceAmount(businessId, user.id, source.invoice.id) > 0 ? source : null;
  const accounts = getSalesAccountOptions(businessId, user.id);
  const taxes = getActiveTaxCodes(businessId, user.id).filter((code) => code.vatCategory && taxCodeUsableFor(code, "sales"));
  const projects = listProjectOptions(businessId, user.id);
  const currencySettings = getCurrencySettings(businessId, user.id);
  const minorUnits = new Map(currencySettings.currencies.map((currency) => [currency.code, currency.minor_unit]));
  const defaultTax =
    (formDefaults.defaultTaxCodeId ? taxes.find((tax) => tax.id === formDefaults.defaultTaxCodeId)?.id : undefined) ??
    taxes.find((tax) => tax.rateBasisPoints === 500)?.id ??
    taxes[0]?.id ??
    "";
  const defaultSalesAccount =
    (formDefaults.defaultSalesAccountId ? accounts.find((a) => a.id === formDefaults.defaultSalesAccountId)?.id : undefined) ??
    accounts[0]?.id ??
    "";
  const lines = selected
    ? selected.lines.map((line) => ({ itemId: line.itemId ?? "", description: line.description, quantity: quantityMicrosToInput(line.quantityMicros), unitPrice: minorToCurrencyInput(line.unitPriceMinor, minorUnits.get(selected.invoice.currencyCode) ?? 2), salesAccountId: line.salesAccountId, taxCodeId: line.taxCodeId, projectId: line.projectId ?? "" }))
    : [{ description: "", quantity: "1", unitPrice: "0.00", salesAccountId: defaultSalesAccount, taxCodeId: defaultTax, projectId: "" }];
  return <div className="page-container"><Link href={selected ? `/b/${businessId}/sales/invoices/${selected.invoice.id}` : `/b/${businessId}/sales/credit-notes`} className="mb-5 inline-flex items-center gap-1.5 text-[13px] text-muted-foreground hover:text-foreground"><ArrowLeft className="size-4" /> {selected?.invoice.invoiceNumber ?? "Sales credit notes"}</Link><PageHeader title="New sales credit note" /><CreditNoteForm
        formExtras={getDocumentFormExtras(businessId, user.id, "sales-credit-note", null)} lineCustomFields={getLineCustomFieldsForForm(businessId, user.id, "sales_credit_note_line").definitions} termsOptions={termsOptions} businessId={businessId} customers={customers.map(({ id, name }) => ({ id, name }))} invoices={invoices.map((invoice) => ({ id: invoice.id, invoiceNumber: invoice.invoiceNumber, customerId: invoice.customerId, balanceMinor: invoice.balanceMinor, currencyCode: invoice.currencyCode, minorUnit: minorUnits.get(invoice.currencyCode) ?? 2, exchangeRateToBase: invoice.exchangeRateToBase, exchangeRateDate: invoice.exchangeRateDate, exchangeRateSource: invoice.exchangeRateSource }))} salesAccounts={accounts.map(({ id, name }) => ({ id, name }))} taxCodes={taxes.map(({ id, name, rateBasisPoints, vatCategory }) => ({ id, name, rateBasisPoints, vatCategory }))} projects={projects.map((project) => ({ id: project.id, code: project.code, name: project.name, customerId: project.customer_id }))} currency={access.business.currency} initial={{ currencyCode: selected?.invoice.currencyCode ?? access.business.currency, exchangeRateToBase: selected?.invoice.exchangeRateToBase ?? "1", exchangeRateDate: selected?.invoice.exchangeRateDate ?? getBusinessTodayIso(), exchangeRateSource: (selected?.invoice.exchangeRateSource as "Base" | "Manual" | "CBUAE") ?? "Base", customerId: selected?.invoice.customerId ?? (customers.some((customer) => customer.id === query.customerId) ? query.customerId! : ""), projectId: selected?.invoice.projectId ?? "", sourceInvoiceId: selected?.invoice.id ?? "", amountsIncludeTax: selected ? Boolean(selected.invoice.amountsIncludeTax) : Boolean(formDefaults.amountsIncludeTax), ...documentDiscountInputOf(selected?.invoice), date: getBusinessTodayIso(), supplyEmirate: selected?.invoice.supplyEmirate ?? "", reference: selected?.invoice.invoiceNumber ?? "", reason: "", notes: formDefaults.defaultNotes ?? "", terms: formDefaults.defaultTerms ?? "", lines }} /></div>;
}
