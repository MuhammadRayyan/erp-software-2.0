import { assertMutationPermission } from "@/core/permissions/mutation-permissions";
import { eq } from "drizzle-orm";
import { cache } from "react";
import { getBusinessDb } from "@/core/db/business";
import { accountingSettings } from "@/core/db/business-schema";
import {
  invoiceNumberingInputSchema,
  type InvoiceNumberingInput,
} from "../numbering-input";
import { highestIssuedNumber } from "./numbering-service";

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
  // D1: a fiscal series can never restart below a number already issued, and the
  // draft series must be distinguishable from it.
  const invoiceHighest = highestIssuedNumber(sqlite, "invoice", data.prefix);
  if (data.nextNumber <= invoiceHighest) {
    throw new Error(`The next invoice number must be above ${invoiceHighest}, the highest ${data.prefix} number already issued.`);
  }
  const creditNoteHighest = highestIssuedNumber(sqlite, "creditNote", data.creditNotePrefix);
  if (data.creditNoteNextNumber <= creditNoteHighest) {
    throw new Error(`The next credit note number must be above ${creditNoteHighest}, the highest ${data.creditNotePrefix} number already issued.`);
  }
  if (data.invoiceDraftPrefix.startsWith(data.prefix) || data.prefix.startsWith(data.invoiceDraftPrefix)) {
    throw new Error("The invoice draft prefix must differ from the invoice prefix.");
  }
  if (data.creditNoteDraftPrefix.startsWith(data.creditNotePrefix) || data.creditNotePrefix.startsWith(data.creditNoteDraftPrefix)) {
    throw new Error("The credit note draft prefix must differ from the credit note prefix.");
  }
  db
    .update(accountingSettings)
    .set({
      invoiceDraftPrefix: data.invoiceDraftPrefix,
      invoiceDraftNextNumber: data.invoiceDraftNextNumber,
      invoiceDraftPadding: data.invoiceDraftPadding,
      creditNoteDraftPrefix: data.creditNoteDraftPrefix,
      creditNoteDraftNextNumber: data.creditNoteDraftNextNumber,
      creditNoteDraftPadding: data.creditNoteDraftPadding,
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
      journalPrefix: data.journalPrefix,
      journalNextNumber: data.journalNextNumber,
      journalPadding: data.journalPadding,
      pdcPrefix: data.pdcPrefix,
      pdcNextNumber: data.pdcNextNumber,
      pdcPadding: data.pdcPadding,
      updatedAt: new Date().toISOString(),
    })
    .where(eq(accountingSettings.id, "default"))
    .run();
}
