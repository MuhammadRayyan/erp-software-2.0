import { shownNumber } from "@/lib/document-name";
import { ownPurchaseNumber, purchaseDocumentName } from "@/modules/documents/engine/purchase-document-name";
import { recordVersion } from "@/modules/shared/record-version";
import { formattedDescription } from "@/modules/documents/line-description";
import { PageHeader } from "@/components/page-header";
import { getTermsSectionOptions } from "@/modules/document-sections/terms-settings-service";
import Link from "@/components/ui/link";
import { notFound } from "next/navigation";
import { Button } from "@/components/ui/button";
import { EditLockNotice } from "@/components/documents/held-fields";
import { getBusinessDb } from "@/core/db/business";
import { PURCHASE_NOTES } from "@/modules/documents/engine/invoice-notes";
import { noteEditLock } from "@/modules/documents/engine/note-edit-lock";
import { knownNoteAmounts } from "@/modules/documents/engine/note-rest";
import { requireModule } from "@/core/permissions/require-module";
import { approvalLimit } from "@/modules/approvals/approval-policy";
import { getPurchaseAccountOptions } from "@/modules/accounting/services/account-service";
import { getActiveTaxCodes } from "@/modules/accounting/services/tax-code-service";
import { listAllSuppliers } from "@/modules/suppliers/supplier-service";
import { listPurchaseInvoices } from "@/modules/purchase-invoices/purchase-invoice-service";
import { listDebitableBillAmounts } from "@/modules/debit-notes/debit-note-service";
import { listProjectOptions } from "@/modules/projects/project-service";
import { DebitNoteForm } from "@/modules/debit-notes/debit-note-form";
import { getDebitNote } from "@/modules/debit-notes/debit-note-service";
import { quantityMicrosToInput } from "@/modules/accounting/calculations/money";
import { minorToCurrencyInput } from "@/modules/currency/conversion";
import { getCurrencySettings } from "@/modules/currency/exchange-rate";
import { Breadcrumbs } from "@/components/breadcrumbs";
import { documentDiscountInputOf } from "@/modules/accounting/calculations/document-pricing";
import { documentSectionsInputOf } from "@/modules/document-sections/sections";
import { getDocumentFormExtras, getLineCustomFieldsForForm } from "@/modules/documents/document-form-extras";

export default async function EditDebitNotePage({
  params,
}: {
  params: Promise<{ businessId: string; debitNoteId: string }>;
}) {
  const { businessId, debitNoteId } = await params;
  const { user, access } = await requireModule(businessId, "purchases");
  const termsOptions = getTermsSectionOptions(businessId, user.id);
  const record = getDebitNote(businessId, user.id, debitNoteId);
  if (!record) notFound();
  if (record.note.documentStatus === "void") {
    return (
      <div className="page-container">
        <PageHeader title="Cancelled debit note" description="Cancelled debit notes are retained for history and cannot be edited." />
        <Button asChild>
          <Link href={`/b/${businessId}/purchases/debit-notes/${debitNoteId}`}>Return to debit note</Link>
        </Button>
      </div>
    );
  }
  const { sqlite } = getBusinessDb(businessId, user.id);
  const editedNote = { ...record.note, number: record.note.debitNoteNumber, date: record.note.debitNoteDate, invoiceId: record.note.purchaseInvoiceId ?? null };
  const lock = noteEditLock(sqlite, PURCHASE_NOTES, editedNote);
  const lineFields = getLineCustomFieldsForForm(businessId, user.id, "debit_note_line", record.lines.map((line) => line.id));

  // What it uses is shown by name, also when it was made inactive since.
  const suppliers = listAllSuppliers(businessId, user.id);
  const expenseAccounts = getPurchaseAccountOptions(businessId, user.id, record.lines.map((line) => line.expenseAccountId));
  const taxCodes = getActiveTaxCodes(businessId, user.id, record.lines.map((line) => line.taxCodeId)).filter(
    (code) => code.vatCategory && ["purchases", "both"].includes(code.direction),
  );
  const projects = listProjectOptions(businessId, user.id, [record.note.projectId, ...record.lines.map((line) => line.projectId)]);
  const allInvoices = listPurchaseInvoices(businessId, user.id);
  const debitable = listDebitableBillAmounts(businessId, user.id, debitNoteId);
  const eligibleInvoices = allInvoices.filter((inv) => inv.document_status === "posted");
  const currencySettings = getCurrencySettings(businessId, user.id);
  const documentMinorUnit =
    currencySettings.currencies.find((entry) => entry.code === record.note.currencyCode)?.minor_unit ?? 2;

  return (
    <div className="page-container">
      <Breadcrumbs
        businessId={businessId}
        items={[
          { label: "Debit notes", href: `/b/${businessId}/purchases/debit-notes` },
          { label: shownNumber(record.note.debitNoteNumber), href: `/b/${businessId}/purchases/debit-notes/${debitNoteId}` },
          { label: "Edit" },
        ]}
      />
      <PageHeader title="Edit debit note" />
      <EditLockNotice lock={lock} />
      <DebitNoteForm
        held={lock?.held}
        formExtras={getDocumentFormExtras(businessId, user.id, "debit-note", debitNoteId)} lineCustomFields={lineFields.definitions} termsOptions={termsOptions}
        businessId={businessId}
        noteId={debitNoteId}
        documentStatus={record.note.documentStatus}
        suppliers={suppliers}
        invoices={eligibleInvoices.map((inv) => ({
          id: inv.id,
          invoiceNumber: purchaseDocumentName({ supplierInvoiceNumber: inv.supplier_invoice_number, internalNumber: inv.internal_number }),
          otherNumber: ownPurchaseNumber({ supplierInvoiceNumber: inv.supplier_invoice_number, internalNumber: inv.internal_number }),
          supplierId: inv.supplier_id,
          balanceMinor: debitable.get(inv.id) ?? 0,
          currencyCode: inv.currency_code,
          minorUnit: inv.currency_minor_unit ?? 2,
          exchangeRateToBase: String(inv.exchange_rate_to_base ?? "1"),
          exchangeRateDate: inv.exchange_rate_date ?? "",
          exchangeRateSource: inv.exchange_rate_source ?? "Base",
        }))}
        expenseAccounts={expenseAccounts}
        taxCodes={taxCodes.map(({ id, name, rateBasisPoints, vatCategory }) => ({ id, name, rateBasisPoints, vatCategory }))}
        projects={projects}
        currency={access.business.currency} approvalLimit={approvalLimit(businessId, user.id, "purchase_invoice")}
        initial={{
          version: recordVersion(businessId, user.id, "debit_notes", debitNoteId),
          // Preview totals with the VAT method the posted document was calculated with (D3).
          ...({ calculationVersion: record.note.documentStatus === "posted" ? record.note.calculationVersion : 2, knownAmounts: knownNoteAmounts(sqlite, PURCHASE_NOTES, editedNote) } as object),
          currencyCode: record.note.currencyCode,
          exchangeRateToBase: record.note.exchangeRateToBase,
          exchangeRateDate: record.note.exchangeRateDate,
          exchangeRateSource: record.note.exchangeRateSource as "Base" | "Manual" | "CBUAE" | "Typed",
          supplierId: record.note.supplierId,
          projectId: record.note.projectId ?? "",
          purchaseInvoiceId: record.note.purchaseInvoiceId ?? "",
          amountsIncludeTax: record.note.amountsIncludeTax,
          ...documentDiscountInputOf(record.note),
          ...documentSectionsInputOf(record.note),
          date: record.note.debitNoteDate,
          taxDate: record.note.taxDate === record.note.debitNoteDate ? "" : record.note.taxDate,
          reference: record.note.reference ?? "",
          lines: record.lines.map((line) => ({
            itemId: line.itemId ?? "",
            description: line.description,
            ...formattedDescription(line),
            quantity: quantityMicrosToInput(line.quantityMicros),
            unitPrice: minorToCurrencyInput(line.unitPriceMinor, documentMinorUnit),
            discountType: line.discountType,
            discountValue: line.discountValue || "0",
            expenseAccountId: line.expenseAccountId,
            taxCodeId: line.taxCodeId,
            projectId: line.projectId ?? "",
            customFields: lineFields.valuesFor(line.id),
          })),
        }}
      />
    </div>
  );
}
