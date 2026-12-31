import { shownNumber } from "@/lib/document-name";
import { eInvoiceHintsActive } from "@/modules/einvoicing/einvoice-service";
import { recordVersion } from "@/modules/shared/record-version";
import { formattedDescription } from "@/modules/documents/line-description";
import { PageHeader } from "@/components/page-header";
import { getTermsSectionOptions } from "@/modules/document-sections/terms-settings-service";
import { notFound } from "next/navigation";
import { EditLockNotice } from "@/components/documents/held-fields";
import { SALES_NOTES } from "@/modules/documents/engine/invoice-notes";
import { noteEditLock } from "@/modules/documents/engine/note-edit-lock";
import { knownNoteAmounts } from "@/modules/documents/engine/note-rest";
import { getBusinessDb } from "@/core/db/business";
import { differingSupplyEmirate } from "@/modules/tax/tax-entry-service";
import { requireModule } from "@/core/permissions/require-module";
import { approvalLimit } from "@/modules/approvals/approval-policy";
import { quantityMicrosToInput } from "@/modules/accounting/calculations/money";
import { defaultInvoiceLineAccountId } from "@/modules/documents/engine/document-action-helpers";
import { getFormDefaults } from "@/modules/form-defaults/form-defaults-service";
import { getSalesAccountOptions } from "@/modules/accounting/services/account-service";
import { getActiveTaxCodes } from "@/modules/accounting/services/tax-code-service";
import { salesTaxCodesForEdit } from "@/modules/tax/uae-vat-config";
import { listCustomers } from "@/modules/customers/customer-service";
import { listProjectOptions } from "@/modules/projects/project-service";
import { CreditNoteForm } from "@/modules/sales-credit-notes/credit-note-form";
import { getCreditNote, listCreditableInvoiceAmounts } from "@/modules/sales-credit-notes/credit-note-service";
import { listInvoices } from "@/modules/sales-invoices/invoice-service";
import { minorToCurrencyInput } from "@/modules/currency/conversion";
import { getCurrencySettings } from "@/modules/currency/exchange-rate";
import { Breadcrumbs } from "@/components/breadcrumbs";
import { documentDiscountInputOf } from "@/modules/accounting/calculations/document-pricing";
import { documentSectionsInputOf } from "@/modules/document-sections/sections";
import { getDocumentFormExtras, getLineCustomFieldsForForm } from "@/modules/documents/document-form-extras";

export default async function EditCreditNotePage({ params }: { params: Promise<{ businessId: string; creditNoteId: string }> }) {
  const { businessId, creditNoteId } = await params;
  const { user, access } = await requireModule(businessId, "sales");
  const termsOptions = getTermsSectionOptions(businessId, user.id);
  const record = getCreditNote(businessId, user.id, creditNoteId);
  if (!record || record.note.documentStatus === "void") notFound();
  const lineFields = getLineCustomFieldsForForm(businessId, user.id, "sales_credit_note_line", record.lines.map((line) => line.id));
  // What it uses is shown by name, also when it was made inactive since.
  const customers = listCustomers(businessId, user.id, true);
  const creditable = listCreditableInvoiceAmounts(businessId, user.id, creditNoteId);
  const invoices = listInvoices(businessId, user.id, { status: "document:posted" })
    .filter((invoice) => invoice.documentStatus === "posted")
    .map((invoice) => ({ ...invoice, balanceMinor: creditable.get(invoice.id) ?? 0 }))
    .filter((invoice) => invoice.balanceMinor > 0 || invoice.id === record.note.sourceInvoiceId);
  const accounts = getSalesAccountOptions(businessId, user.id, record.lines.map((line) => line.salesAccountId));
  const taxCodeIds = record.lines.map((line) => line.taxCodeId);
  const taxes = salesTaxCodesForEdit(getActiveTaxCodes(businessId, user.id, taxCodeIds), taxCodeIds);
  const projects = listProjectOptions(businessId, user.id, [record.note.projectId, ...record.lines.map((line) => line.projectId)]);
  const currencySettings = getCurrencySettings(businessId, user.id);
  const minorUnits = new Map(currencySettings.currencies.map((currency) => [currency.code, currency.minor_unit]));
  const { sqlite } = getBusinessDb(businessId, user.id);
  const lock = noteEditLock(sqlite, SALES_NOTES, { ...record.note, number: record.note.creditNoteNumber, invoiceId: record.note.sourceInvoiceId });
  const otherEmirate = differingSupplyEmirate(getBusinessDb(businessId, user.id).sqlite, "sales_credit_note", record.note, record.lines.map((line) => taxes.find((code) => code.id === line.taxCodeId)));
  return <div className="page-container">
    <Breadcrumbs
      businessId={businessId}
      items={[
        { label: "Sales credit notes", href: `/b/${businessId}/sales/credit-notes` },
        { label: shownNumber(record.note.creditNoteNumber), href: `/b/${businessId}/sales/credit-notes/${creditNoteId}` },
        { label: "Edit" },
      ]}
    />
    <PageHeader title="Edit sales credit note" />
    <EditLockNotice lock={lock} />
    <CreditNoteForm eInvoicingActive={eInvoiceHintsActive(businessId, user.id)}
        held={lock?.held}
        formExtras={getDocumentFormExtras(businessId, user.id, "sales-credit-note", creditNoteId)} lineCustomFields={lineFields.definitions} termsOptions={termsOptions}
      businessId={businessId}
      noteId={creditNoteId}
      documentStatus={record.note.documentStatus}
      showSupplyEmirate={Boolean(otherEmirate)}
      customers={customers.map(({ id, name, isActive }) => ({ id, name, isActive }))}
      invoices={invoices.map((invoice) => ({ id: invoice.id, invoiceNumber: invoice.invoiceNumber, customerId: invoice.customerId, balanceMinor: invoice.balanceMinor, currencyCode: invoice.currencyCode, minorUnit: minorUnits.get(invoice.currencyCode) ?? 2, exchangeRateToBase: invoice.exchangeRateToBase, exchangeRateDate: invoice.exchangeRateDate, exchangeRateSource: invoice.exchangeRateSource }))}
      salesAccounts={accounts.map(({ id, name }) => ({ id, name }))}
      defaultSalesAccountId={defaultInvoiceLineAccountId(sqlite, "sales", getFormDefaults(businessId, user.id, "sales-credit-note").defaultSalesAccountId)}
      taxCodes={taxes.map(({ id, name, rateBasisPoints, vatCategory }) => ({ id, name, rateBasisPoints, vatCategory }))}
      projects={projects}
      currency={access.business.currency} approvalLimit={approvalLimit(businessId, user.id, "sales_invoice")}
      initial={{
        version: recordVersion(businessId, user.id, "sales_credit_notes", creditNoteId),
        // Preview totals with the VAT method the posted document was calculated with (D3).
        ...({ calculationVersion: record.note.documentStatus === "posted" ? record.note.calculationVersion : 2, knownAmounts: knownNoteAmounts(sqlite, SALES_NOTES, { ...record.note, invoiceId: record.note.sourceInvoiceId }) } as object),
        currencyCode: record.note.currencyCode,
        exchangeRateToBase: record.note.exchangeRateToBase,
        exchangeRateDate: record.note.exchangeRateDate,
        exchangeRateSource: record.note.exchangeRateSource as "Base" | "Manual" | "CBUAE" | "Typed",
        customerId: record.note.customerId,
        projectId: record.note.projectId ?? "",
        sourceInvoiceId: record.note.sourceInvoiceId,
        amountsIncludeTax: Boolean(record.note.amountsIncludeTax),
        ...documentDiscountInputOf(record.note),
        ...documentSectionsInputOf(record.note),
        date: record.note.date,
        supplyEmirate: otherEmirate ?? (record.note.supplyEmirate as typeof otherEmirate) ?? "",
        reference: record.note.reference ?? "",
        reason: record.note.reason ?? "",
        notes: record.note.notes ?? "",
        einvoiceReasonCode: (record.note.eInvoiceReasonCode ?? "") as any,
        lines: record.lines.map((line) => ({
          itemId: line.itemId ?? "",
          description: line.description,
          ...formattedDescription(line),
          quantity: quantityMicrosToInput(line.quantityMicros),
          unitPrice: minorToCurrencyInput(line.unitPriceMinor, minorUnits.get(record.note.currencyCode) ?? 2),
          discountType: ((line as any).discountType as "none" | "percentage" | "fixed") || "none",
          discountValue: String((line as any).discountValue ?? "0"),
          salesAccountId: line.salesAccountId,
          taxCodeId: line.taxCodeId,
          projectId: line.projectId ?? "",
          customFields: lineFields.valuesFor(line.id),
        })),
      }}
    />
  </div>;
}
