import { pricesIncludeVatByDefault } from "@/modules/tax/tax-settings-service";
import { eInvoiceHintsActive } from "@/modules/einvoicing/einvoice-service";
import { withMade } from "@/lib/way-back";
import { defaultTaxCodeId } from "@/modules/tax/default-tax-code";
import { getTaxDefaults } from "@/modules/tax/tax-defaults-service";
import { Breadcrumbs } from "@/components/breadcrumbs";
import { PageHeader } from "@/components/page-header";
import { getTermsSectionOptions } from "@/modules/document-sections/terms-settings-service";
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
import { noteFormStart } from "@/modules/documents/note-start-service";
import { getCurrencySettings } from "@/modules/currency/exchange-rate";
import { getFormDefaults } from "@/modules/form-defaults/form-defaults-service";
import { defaultInvoiceLineAccountId } from "@/modules/documents/engine/document-action-helpers";
import { getBusinessDb } from "@/core/db/business";
import { getBusinessTodayIso } from "@/core/format";
import type { CreditNoteInput } from "@/modules/sales-credit-notes/credit-note-input";
import { getDocumentFormExtras, getLineCustomFieldsForForm } from "@/modules/documents/document-form-extras";

export default async function NewCreditNotePage({ params, searchParams }: { params: Promise<{ businessId: string }>; searchParams: Promise<{ made?: string; invoiceId?: string; customerId?: string }> }) {
  const { businessId } = await params;
  const query = withMade(await searchParams);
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
  const start = noteFormStart(businessId, user.id, "sales", selected?.invoice.id);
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
  const defaultSalesAccount = defaultInvoiceLineAccountId(getBusinessDb(businessId, user.id).sqlite, "sales", formDefaults.defaultSalesAccountId);
  const lines = start
    ? (start.lines as unknown as CreditNoteInput["lines"])
    : [{ description: "", quantity: "1", unitPrice: "0.00", salesAccountId: defaultSalesAccount, taxCodeId: defaultTax, projectId: "" }];
  return <div className="page-container"><Breadcrumbs businessId={businessId} items={[{ label: "Sales credit notes", href: `/b/${businessId}/sales/credit-notes` }, { label: "New sales credit note" }]} /><PageHeader title="New sales credit note" /><CreditNoteForm eInvoicingActive={eInvoiceHintsActive(businessId, user.id)}
        formExtras={getDocumentFormExtras(businessId, user.id, "sales-credit-note", null, [{ documentType: "sales-invoice", documentId: start ? selected?.invoice.id : null }])} lineCustomFields={getLineCustomFieldsForForm(businessId, user.id, "sales_credit_note_line").definitions} termsOptions={termsOptions} businessId={businessId} taxDefaults={taxDefaults} customers={customers.map(({ id, name, isActive }) => ({ id, name, isActive }))} invoices={invoices.map((invoice) => ({ id: invoice.id, invoiceNumber: invoice.invoiceNumber, customerId: invoice.customerId, balanceMinor: invoice.balanceMinor, currencyCode: invoice.currencyCode, minorUnit: minorUnits.get(invoice.currencyCode) ?? 2, exchangeRateToBase: invoice.exchangeRateToBase, exchangeRateDate: invoice.exchangeRateDate, exchangeRateSource: invoice.exchangeRateSource }))} salesAccounts={accounts.map(({ id, name }) => ({ id, name }))} defaultSalesAccountId={defaultSalesAccount} taxCodes={taxes.map(({ id, name, rateBasisPoints, vatCategory }) => ({ id, name, rateBasisPoints, vatCategory }))} projects={projects} currency={access.business.currency} approvalLimit={approvalLimit(businessId, user.id, "sales_invoice")} initial={{ currencyCode: selected?.invoice.currencyCode ?? access.business.currency, exchangeRateToBase: selected?.invoice.exchangeRateToBase ?? "1", exchangeRateDate: selected?.invoice.exchangeRateDate ?? getBusinessTodayIso(), exchangeRateSource: (selected?.invoice.exchangeRateSource as "Base" | "Manual" | "CBUAE" | "Typed") ?? "Base", customerId: selected?.invoice.customerId ?? (customers.some((customer) => customer.isActive && customer.id === query.customerId) ? query.customerId! : ""), projectId: start?.projectId ?? "", sourceInvoiceId: selected?.invoice.id ?? "", amountsIncludeTax: start?.amountsIncludeTax ?? pricesIncludeVatByDefault(businessId, user.id, formDefaults), documentDiscountType: start?.documentDiscountType ?? "none", documentDiscountValue: start?.documentDiscountValue ?? "", ...({ knownAmounts: start?.knownAmounts ?? [] } as object), date: getBusinessTodayIso(), supplyEmirate: (start?.supplyEmirate ?? "") as CreditNoteInput["supplyEmirate"], reference: start?.reference ?? "", reason: "", notes: formDefaults.defaultNotes ?? "", terms: formDefaults.defaultTerms ?? "", lines }} /></div>;
}
