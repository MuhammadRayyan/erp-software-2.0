import { versionInput } from "@/modules/shared/record-version-input";
import { z } from "zod";
import { ungroupNumber } from "@/lib/number-text";

const pdcDirections = ["receivable", "payable"] as const;
export type PdcDirection = (typeof pdcDirections)[number];

export type PdcStatus = "held" | "deposited" | "cleared" | "bounced" | "cancelled";

/**
 * post_dated: dated in the future, banked on/after its date.
 * current: dated today or earlier, banked straight away.
 */
export const chequeTypes = ["post_dated", "current"] as const;
export type ChequeType = (typeof chequeTypes)[number];

export const CHEQUE_TYPE_LABELS: Record<ChequeType, string> = {
  post_dated: "Post-dated",
  current: "Current",
};

export const pdcInputSchema = z.object({
  version: versionInput,
  chequeType: z.enum(chequeTypes).optional().default("post_dated"),
  direction: z.enum(pdcDirections),
  chequeNumber: z.string().trim().min(1, "Enter the cheque number").max(60),
  /** The other party's bank, for received cheques; an issued cheque is drawn on `bankAccountId`. */
  chequeBankName: z.string().trim().max(120).optional().default(""),
  issueDate: z.iso.date("Enter a valid issue date"),
  maturityDate: z.iso.date("Enter a valid maturity date"),
  customerId: z.string().trim().optional().default(""),
  supplierId: z.string().trim().optional().default(""),
  salesInvoiceId: z.string().trim().optional().default(""),
  purchaseInvoiceId: z.string().trim().optional().default(""),
  bankAccountId: z.string().trim().min(1, "Select the clearing bank account"),
  amount: z.string().trim().min(1, "Enter cheque amount"),
  reference: z.string().trim().max(100).optional().default(""),
  notes: z.string().trim().max(500).optional().default(""),
}).superRefine((data, ctx) => {
  const handedOver = data.direction === "receivable" ? "received" : "issued";
  // A current cheque may carry a date a little before the day it was handed over.
  if (data.chequeType !== "current" && data.maturityDate < data.issueDate) {
    ctx.addIssue({
      code: "custom",
      path: ["maturityDate"],
      message: `Cheque date cannot be before the date ${handedOver}.`,
    });
  }
  if (data.direction === "receivable" && !data.customerId) {
    ctx.addIssue({
      code: "custom",
      path: ["customerId"],
      message: "Select the customer.",
    });
  }
  if (data.direction === "payable" && !data.supplierId) {
    ctx.addIssue({
      code: "custom",
      path: ["supplierId"],
      message: "Select the supplier.",
    });
  }
  // A current cheque is dated on or before the day it is handed over.
  if (data.chequeType === "current" && data.maturityDate > data.issueDate) {
    ctx.addIssue({ code: "custom", path: ["maturityDate"], message: `A current cheque cannot be dated after the day it was ${handedOver}.` });
  }
  // Precision depends on the bank account's currency; the service checks it.
  const amount = ungroupNumber(data.amount ?? "");
  if (amount && (!/^\d+(\.\d+)?$/.test(amount) || Number(amount) <= 0)) {
    ctx.addIssue({ code: "custom", path: ["amount"], message: "Enter a valid positive cheque amount." });
  }
});

export type PdcInput = z.input<typeof pdcInputSchema>;
