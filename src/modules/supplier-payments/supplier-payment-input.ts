import { z } from "zod";
import { exchangeRateInputShape } from "@/modules/currency/currency-input";
import { positiveMoneySchema } from "@/core/validation/document-schemas";
import { documentHeaderCustomFieldsShape } from "@/modules/documents/document-extras-input";

const supplierPaymentAllocationInputSchema = z.object({
  invoiceId: z.string().trim().min(1, "Purchase invoice ID is required"),
  amount: positiveMoneySchema,
});

export const supplierPaymentInputSchema = z.object({
  ...exchangeRateInputShape,
  supplierId: z.string().uuid("Choose a supplier"),
  purchaseInvoiceId: z.string().trim().optional(),
  invoiceId: z.string().trim().optional(),
  date: z.iso.date("Enter a valid payment date"),
  bankAccountId: z.string().min(1, "Choose a Bank or Cash account"),
  amount: positiveMoneySchema,
  /** What arrived in the bank, or left it, in the base currency; empty: worked out from the rate. */
  bankAmount: z.union([z.literal(""), positiveMoneySchema]).optional(),
  /** What becomes of the rest when less was paid: still owed (empty), or nothing more to pay. */
  closeAs: z.enum(["", "write_off"]).optional(),
  reference: z.string().trim().max(100).optional().default(""),
  description: z.string().trim().max(300).optional().default(""),
  allocations: z.array(supplierPaymentAllocationInputSchema).optional(),
  /** Of an edit: what the form was opened with (settlement-service.ts, `settlementVersion`). */
  version: z.string().max(64).optional(),
  ...documentHeaderCustomFieldsShape,
});

export type SupplierPaymentInput = z.input<typeof supplierPaymentInputSchema>;

export type ApplySupplierPaymentCreditInput = { paymentId: string; invoiceId: string; amount: string };
