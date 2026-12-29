import { assertMutationPermission } from "@/core/permissions/mutation-permissions";
import { eq } from "drizzle-orm";
import { cache } from "react";
import { getBusinessDb } from "@/core/db/business";
import { accountingSettings } from "@/core/db/business-schema";
import {
  invoiceNumberingInputSchema,
  type InvoiceNumberingInput,
} from "../numbering-input";
import { recordActivity } from "@/modules/activity-log/activity-log-service";
import { recordChanges, whatChanged } from "@/modules/activity-log/what-changed";
import { highestIssuedNumber, POSTING_NUMBERED, type PostingNumberedKind } from "./numbering-service";

export const getAccountingSettings = cache((businessId: string, userId: string) => {
  const settings = getBusinessDb(businessId, userId).db
    .select()
    .from(accountingSettings)
    .where(eq(accountingSettings.id, "default"))
    .get();
  if (!settings) throw new Error("Accounting settings are not configured for this business.");
  return settings;
});

export function updateInvoiceNumbering(
  businessId: string,
  userId: string,
  input: InvoiceNumberingInput,
) {
  assertMutationPermission(businessId, userId, "settings", "edit");
  const data = invoiceNumberingInputSchema.parse(input);
  const { sqlite, db } = getBusinessDb(businessId, userId);
  // D1: a fiscal series can never restart at or below a number already issued,
  // and each draft series must be distinguishable from its fiscal series.
  const postingSeries: { kind: PostingNumberedKind; prefix: string; next: number; draftPrefix: string }[] = [
    { kind: "invoice", prefix: data.prefix, next: data.nextNumber, draftPrefix: data.invoiceDraftPrefix },
    { kind: "creditNote", prefix: data.creditNotePrefix, next: data.creditNoteNextNumber, draftPrefix: data.creditNoteDraftPrefix },
    { kind: "purchaseInvoice", prefix: data.purchaseInvoicePrefix, next: data.purchaseInvoiceNextNumber, draftPrefix: data.purchaseInvoiceDraftPrefix },
    { kind: "debitNote", prefix: data.debitNotePrefix, next: data.debitNoteNextNumber, draftPrefix: data.debitNoteDraftPrefix },
    { kind: "receipt", prefix: data.receiptPrefix, next: data.receiptNextNumber, draftPrefix: data.receiptDraftPrefix },
    { kind: "supplierPayment", prefix: data.supplierPaymentPrefix, next: data.supplierPaymentNextNumber, draftPrefix: data.supplierPaymentDraftPrefix },
    { kind: "salesQuote", prefix: data.salesQuotePrefix, next: data.salesQuoteNextNumber, draftPrefix: data.salesQuoteDraftPrefix },
    { kind: "salesOrder", prefix: data.salesOrderPrefix, next: data.salesOrderNextNumber, draftPrefix: data.salesOrderDraftPrefix },
    { kind: "purchaseQuote", prefix: data.purchaseQuotePrefix, next: data.purchaseQuoteNextNumber, draftPrefix: data.purchaseQuoteDraftPrefix },
    { kind: "purchaseOrder", prefix: data.purchaseOrderPrefix, next: data.purchaseOrderNextNumber, draftPrefix: data.purchaseOrderDraftPrefix },
    { kind: "salesProforma", prefix: data.salesProformaPrefix, next: data.salesProformaNextNumber, draftPrefix: data.salesProformaDraftPrefix },
    { kind: "purchaseProforma", prefix: data.purchaseProformaPrefix, next: data.purchaseProformaNextNumber, draftPrefix: data.purchaseProformaDraftPrefix },
  ];
  for (const series of postingSeries) {
    const label = POSTING_NUMBERED[series.kind].label;
    const highest = highestIssuedNumber(sqlite, series.kind, series.prefix);
    if (series.next <= highest) {
      throw new Error(`The next ${label} number must be above ${highest}, the highest ${series.prefix} number already issued.`);
    }
    if (series.draftPrefix.startsWith(series.prefix) || series.prefix.startsWith(series.draftPrefix)) {
      throw new Error(`The ${label} draft prefix must differ from the ${label} prefix.`);
    }
  }
  assertDistinctPrefixes(data);
  const readSettings = () => sqlite.prepare("SELECT * FROM business_accounting_settings WHERE id = 'default'").get() as Record<string, unknown>;
  const before = readSettings();
  db
    .update(accountingSettings)
    .set({
      invoiceDraftPrefix: data.invoiceDraftPrefix,
      invoiceDraftNextNumber: data.invoiceDraftNextNumber,
      invoiceDraftPadding: data.invoiceDraftPadding,
      creditNoteDraftPrefix: data.creditNoteDraftPrefix,
      creditNoteDraftNextNumber: data.creditNoteDraftNextNumber,
      creditNoteDraftPadding: data.creditNoteDraftPadding,
      purchaseInvoiceDraftPrefix: data.purchaseInvoiceDraftPrefix,
      purchaseInvoiceDraftNextNumber: data.purchaseInvoiceDraftNextNumber,
      purchaseInvoiceDraftPadding: data.purchaseInvoiceDraftPadding,
      debitNoteDraftPrefix: data.debitNoteDraftPrefix,
      debitNoteDraftNextNumber: data.debitNoteDraftNextNumber,
      debitNoteDraftPadding: data.debitNoteDraftPadding,
      receiptDraftPrefix: data.receiptDraftPrefix,
      receiptDraftNextNumber: data.receiptDraftNextNumber,
      receiptDraftPadding: data.receiptDraftPadding,
      supplierPaymentDraftPrefix: data.supplierPaymentDraftPrefix,
      supplierPaymentDraftNextNumber: data.supplierPaymentDraftNextNumber,
      supplierPaymentDraftPadding: data.supplierPaymentDraftPadding,
      salesQuoteDraftPrefix: data.salesQuoteDraftPrefix,
      salesQuoteDraftNextNumber: data.salesQuoteDraftNextNumber,
      salesQuoteDraftPadding: data.salesQuoteDraftPadding,
      salesOrderDraftPrefix: data.salesOrderDraftPrefix,
      salesOrderDraftNextNumber: data.salesOrderDraftNextNumber,
      salesOrderDraftPadding: data.salesOrderDraftPadding,
      purchaseQuoteDraftPrefix: data.purchaseQuoteDraftPrefix,
      purchaseQuoteDraftNextNumber: data.purchaseQuoteDraftNextNumber,
      purchaseQuoteDraftPadding: data.purchaseQuoteDraftPadding,
      purchaseOrderDraftPrefix: data.purchaseOrderDraftPrefix,
      purchaseOrderDraftNextNumber: data.purchaseOrderDraftNextNumber,
      purchaseOrderDraftPadding: data.purchaseOrderDraftPadding,
      salesProformaDraftPrefix: data.salesProformaDraftPrefix,
      salesProformaDraftNextNumber: data.salesProformaDraftNextNumber,
      salesProformaDraftPadding: data.salesProformaDraftPadding,
      purchaseProformaDraftPrefix: data.purchaseProformaDraftPrefix,
      purchaseProformaDraftNextNumber: data.purchaseProformaDraftNextNumber,
      purchaseProformaDraftPadding: data.purchaseProformaDraftPadding,
      salesProformaPrefix: data.salesProformaPrefix,
      salesProformaNextNumber: data.salesProformaNextNumber,
      salesProformaPadding: data.salesProformaPadding,
      purchaseProformaPrefix: data.purchaseProformaPrefix,
      purchaseProformaNextNumber: data.purchaseProformaNextNumber,
      purchaseProformaPadding: data.purchaseProformaPadding,
      invoicePrefix: data.prefix,
      invoiceNextNumber: data.nextNumber,
      invoicePadding: data.padding,
      creditNotePrefix: data.creditNotePrefix,
      creditNoteNextNumber: data.creditNoteNextNumber,
      creditNotePadding: data.creditNotePadding,
      salesQuotePrefix: data.salesQuotePrefix,
      salesQuoteNextNumber: data.salesQuoteNextNumber,
      salesQuotePadding: data.salesQuotePadding,
      salesOrderPrefix: data.salesOrderPrefix,
      salesOrderNextNumber: data.salesOrderNextNumber,
      salesOrderPadding: data.salesOrderPadding,
      receiptPrefix: data.receiptPrefix,
      receiptNextNumber: data.receiptNextNumber,
      receiptPadding: data.receiptPadding,
      purchaseQuotePrefix: data.purchaseQuotePrefix,
      purchaseQuoteNextNumber: data.purchaseQuoteNextNumber,
      purchaseQuotePadding: data.purchaseQuotePadding,
      purchaseOrderPrefix: data.purchaseOrderPrefix,
      purchaseOrderNextNumber: data.purchaseOrderNextNumber,
      purchaseOrderPadding: data.purchaseOrderPadding,
      purchaseInvoicePrefix: data.purchaseInvoicePrefix,
      purchaseInvoiceNextNumber: data.purchaseInvoiceNextNumber,
      purchaseInvoicePadding: data.purchaseInvoicePadding,
      supplierPaymentPrefix: data.supplierPaymentPrefix,
      supplierPaymentNextNumber: data.supplierPaymentNextNumber,
      supplierPaymentPadding: data.supplierPaymentPadding,
      customerRefundPrefix: data.customerRefundPrefix,
      customerRefundNextNumber: data.customerRefundNextNumber,
      customerRefundPadding: data.customerRefundPadding,
      supplierRefundPrefix: data.supplierRefundPrefix,
      supplierRefundNextNumber: data.supplierRefundNextNumber,
      supplierRefundPadding: data.supplierRefundPadding,
      debitNotePrefix: data.debitNotePrefix,
      debitNoteNextNumber: data.debitNoteNextNumber,
      debitNotePadding: data.debitNotePadding,
      projectPrefix: data.projectPrefix,
      projectNextNumber: data.projectNextNumber,
      projectPadding: data.projectPadding,
      goodsReceiptPrefix: data.goodsReceiptPrefix,
      goodsReceiptNextNumber: data.goodsReceiptNextNumber,
      goodsReceiptPadding: data.goodsReceiptPadding,
      deliveryNotePrefix: data.deliveryNotePrefix,
      deliveryNoteNextNumber: data.deliveryNoteNextNumber,
      deliveryNotePadding: data.deliveryNotePadding,
      stockAdjustmentPrefix: data.stockAdjustmentPrefix,
      stockAdjustmentNextNumber: data.stockAdjustmentNextNumber,
      stockAdjustmentPadding: data.stockAdjustmentPadding,
      bankTransactionPrefix: data.bankTransactionPrefix,
      bankTransactionNextNumber: data.bankTransactionNextNumber,
      bankTransactionPadding: data.bankTransactionPadding,
      bankTransferPrefix: data.bankTransferPrefix,
      bankTransferNextNumber: data.bankTransferNextNumber,
      bankTransferPadding: data.bankTransferPadding,
      manualJournalPrefix: data.manualJournalPrefix,
      manualJournalNextNumber: data.manualJournalNextNumber,
      manualJournalPadding: data.manualJournalPadding,
      journalPrefix: data.journalPrefix,
      journalNextNumber: data.journalNextNumber,
      journalPadding: data.journalPadding,
      payslipPrefix: data.payslipPrefix,
      payslipNextNumber: data.payslipNextNumber,
      payslipPadding: data.payslipPadding,
      employeePrefix: data.employeePrefix,
      employeeNextNumber: data.employeeNextNumber,
      employeePadding: data.employeePadding,
      employeeAdvancePrefix: data.employeeAdvancePrefix,
      employeeAdvanceNextNumber: data.employeeAdvanceNextNumber,
      employeeAdvancePadding: data.employeeAdvancePadding,
      salaryPaymentPrefix: data.salaryPaymentPrefix,
      salaryPaymentNextNumber: data.salaryPaymentNextNumber,
      salaryPaymentPadding: data.salaryPaymentPadding,
      pdcPrefix: data.pdcPrefix,
      pdcNextNumber: data.pdcNextNumber,
      pdcPadding: data.pdcPadding,
      updatedAt: new Date().toISOString(),
    })
    .where(eq(accountingSettings.id, "default"))
    .run();
  const after = readSettings();
  const changed = Object.entries(after)
    .filter(([column, value]) => column !== "updated_at" && before[column] !== value)
    .map(([column, value]) => [column, { from: before[column], to: value }]);
  recordActivity(businessId, {
    userId, action: "settings_changed", entityType: "numbering", entityId: "default",
    summary: `Updated document numbering: ${whatChanged(recordChanges({ ...before, updated_at: null }, { ...after, updated_at: null })) || "nothing changed"}`, details: { changed: Object.fromEntries(changed) }, sqlite,
  });
}

const PREFIX_LABELS: Partial<Record<keyof InvoiceNumberingInput, string>> = {
  prefix: "Sales Invoice",
  invoiceDraftPrefix: "Sales Invoice draft",
  creditNotePrefix: "Sales Credit Note",
  creditNoteDraftPrefix: "Sales Credit Note draft",
  salesQuotePrefix: "Sales Quote",
  salesQuoteDraftPrefix: "Sales Quote draft",
  salesOrderPrefix: "Sales Order",
  salesOrderDraftPrefix: "Sales Order draft",
  receiptPrefix: "Customer Receipt",
  receiptDraftPrefix: "Customer Receipt draft",
  purchaseQuotePrefix: "Purchase Quote",
  purchaseQuoteDraftPrefix: "Purchase Quote draft",
  purchaseOrderPrefix: "Purchase Order",
  purchaseOrderDraftPrefix: "Purchase Order draft",
  salesProformaPrefix: "Pro forma invoice",
  salesProformaDraftPrefix: "Pro forma invoice draft",
  purchaseProformaPrefix: "Supplier pro forma",
  purchaseProformaDraftPrefix: "Supplier pro forma draft",
  purchaseInvoicePrefix: "Purchase Invoice",
  purchaseInvoiceDraftPrefix: "Purchase Invoice draft",
  supplierPaymentPrefix: "Payment",
  supplierPaymentDraftPrefix: "Payment draft",
  customerRefundPrefix: "Customer Refund",
  supplierRefundPrefix: "Supplier Refund",
  debitNotePrefix: "Supplier Debit Note",
  debitNoteDraftPrefix: "Supplier Debit Note draft",
  projectPrefix: "Project",
  goodsReceiptPrefix: "Goods Receipt",
  deliveryNotePrefix: "Delivery Note",
  stockAdjustmentPrefix: "Stock Adjustment",
  bankTransactionPrefix: "Bank Transaction",
  bankTransferPrefix: "Bank Transfer",
  manualJournalPrefix: "Manual Journal Entry",
  journalPrefix: "Journal Entry",
  payslipPrefix: "Payslip",
  employeePrefix: "Employee ID",
  employeeAdvancePrefix: "Employee Advance",
  salaryPaymentPrefix: "Salary Payment",
  pdcPrefix: "Post-dated Cheque",
};

/** Two series sharing a prefix would print the same number on different documents (e.g. DN-0001). */
function assertDistinctPrefixes(data: Record<string, unknown>) {
  const seen = new Map<string, string>();
  for (const [key, label] of Object.entries(PREFIX_LABELS)) {
    const value = data[key];
    if (typeof value !== "string" || !value.trim()) continue;
    const normalized = value.trim().toUpperCase();
    const other = seen.get(normalized);
    if (other) throw new Error(`The ${label} prefix "${value.trim()}" is already used by ${other}. Each document type needs its own prefix.`);
    seen.set(normalized, label);
  }
}
