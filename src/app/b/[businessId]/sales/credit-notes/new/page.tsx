import { defaultTaxCodeId } from "@/modules/tax/default-tax-code";
import { getTaxDefaults } from "@/modules/tax/tax-defaults-service";
import { PageHeader } from "@/components/page-header";
import { getTermsSectionOptions } from "@/modules/document-sections/terms-settings-service";
import Link from "@/components/ui/link";
import { ArrowLeft } from "lucide-react";
import { requireModule } from "@/core/permissions/require-module";
import { approvalLimit } from "@/modules/approvals/approval-policy";
import { getSalesAccountOptions } from "@/modules/accounting/services/account-service";
import { getActiveTaxCodes } from "@/modules/accounting/services/tax-code-service";
import { taxCodeUsableFor } from "@/modules/tax/uae-vat-config";
import { listCustomers } from "@/modules/customers/customer-service";
import { listProjectOptions } from "@/modules/projects/project-service";
import { CreditNoteForm } from "@/modules/sales-credit-notes/credit-note-form";
import { listInvoices } from "@/modules/sales-invoices/invoice-service";
import { creditableSourceInvoice, listCreditableInvoiceAmounts } from "@/modules/sales-credit-notes/credit-note-service";
import { creditNoteLinesFromInvoice } from "@/modules/documents/engine/document-prefill";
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
  // Paid invoices can be credited too: the part above the open balance becomes customer credit.
  const creditable = listCreditableInvoiceAmounts(businessId, user.id);
  const invoices = listInvoices(businessId, user.id, { status: "document:posted" })
    .filter((invoice) => invoice.documentStatus === "posted")
    .map((invoice) => ({ ...invoice, balanceMinor: creditable.get(invoice.id) ?? 0 }))
    .filter((invoice) => invoice.balanceMinor > 0);
  const selected = creditableSourceInvoice(businessId, user.id, query.invoiceId);
  // What the invoice uses is shown by name, also when it was made inactive since.
  const usedLines = selected?.lines ?? [];
  const customers = listCustomers(businessId, user.id, true);
  const accounts = getSalesAccountOptions(businessId, user.id, usedLines.map((line) => line.salesAccountId));
  const taxes = getActiveTaxCodes(businessId, user.id, usedLines.map((line) => line.taxCodeId)).filter((code) => code.vatCategory && taxCodeUsableFor(code, "sales"));
  const projects = listProjectOptions(businessId, user.id, [selected?.invoice.projectId ?? null, ...usedLines.map((line) => line.projectId)]);
  const currencySettings = getCurrencySettings(businessId, user.id);
  const minorUnits = new Map(currencySettings.currencies.map((currency) => [currency.code, currency.minor_unit]));
  const taxDefaults = getTaxDefaults(businessId, user.id, "sales", formDefaults.defaultTaxCodeId);
  const defaultTax = defaultTaxCodeId(taxDefaults, getBusinessTodayIso());
  const defaultSalesAccount =
    (formDefaults.defaultSalesAccountId ? accounts.find((a) => a.id === formDefaults.defaultSalesAccountId)?.id : undefined) ??
    accounts[0]?.id ??
    "";
  const lines = selected
    ? creditNoteLinesFromInvoice(selected.lines, selected.invoice.currencyCode, minorUnits.get(selected.invoice.currencyCode) ?? 2)
    : [{ description: "", quantity: "1", unitPrice: "0.00", salesAccountId: defaultSalesAccount, taxCodeId: defaultTax, projectId: "" }];
  // The reference is the customer's PO number, as on the invoice (the e-invoice sends it as such); the invoice itself is linked.
  return <div className="page-container"><Link href={selected ? `/b/${businessId}/sales/invoices/${selected.invoice.id}` : `/b/${businessId}/sales/credit-notes`} className="mb-5 inline-flex items-center gap-1.5 text-[13px] text-muted-foreground hover:text-foreground"><ArrowLeft className="size-4" /> {selected?.invoice.invoiceNumber ?? "Sales credit notes"}</Link><PageHeader title="New sales credit note" /><CreditNoteForm
        formExtras={getDocumentFormExtras(businessId, user.id, "sales-credit-note", null)} lineCustomFields={getLineCustomFieldsForForm(businessId, user.id, "sales_credit_note_line").definitions} termsOptions={termsOptions} businessId={businessId} taxDefaults={taxDefaults} customers={customers.map(({ id, name, isActive }) => ({ id, name, isActive }))} invoices={invoices.map((invoice) => ({ id: invoice.id, invoiceNumber: invoice.invoiceNumber, customerId: invoice.customerId, balanceMinor: invoice.balanceMinor, currencyCode: invoice.currencyCode, minorUnit: minorUnits.get(invoice.currencyCode) ?? 2, exchangeRateToBase: invoice.exchangeRateToBase, exchangeRateDate: invoice.exchangeRateDate, exchangeRateSource: invoice.exchangeRateSource }))} salesAccounts={accounts.map(({ id, name }) => ({ id, name }))} taxCodes={taxes.map(({ id, name, rateBasisPoints, vatCategory }) => ({ id, name, rateBasisPoints, vatCategory }))} projects={projects.map((project) => ({ id: project.id, code: project.code, name: project.name, customerId: project.customer_id }))} currency={access.business.currency} approvalLimit={approvalLimit(businessId, user.id, "sales_invoice")} initial={{ currencyCode: selected?.invoice.currencyCode ?? access.business.currency, exchangeRateToBase: selected?.invoice.exchangeRateToBase ?? "1", exchangeRateDate: selected?.invoice.exchangeRateDate ?? getBusinessTodayIso(), exchangeRateSource: (selected?.invoice.exchangeRateSource as "Base" | "Manual" | "CBUAE") ?? "Base", customerId: selected?.invoice.customerId ?? (customers.some((customer) => customer.isActive && customer.id === query.customerId) ? query.customerId! : ""), projectId: selected?.invoice.projectId ?? "", sourceInvoiceId: selected?.invoice.id ?? "", amountsIncludeTax: selected ? Boolean(selected.invoice.amountsIncludeTax) : Boolean(formDefaults.amountsIncludeTax), ...documentDiscountInputOf(selected?.invoice), date: getBusinessTodayIso(), supplyEmirate: selected?.invoice.supplyEmirate ?? "", reference: selected?.invoice.reference ?? "", reason: "", notes: formDefaults.defaultNotes ?? "", terms: formDefaults.defaultTerms ?? "", lines }} /></div>;
}
