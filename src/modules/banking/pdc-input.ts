import { versionInput } from "@/modules/shared/record-version-input";
import { z } from "zod";
import { ungroupNumber } from "@/lib/number-text";

const pdcDirections = ["receivable", "payable"] as const;
export type PdcDirection = (typeof pdcDirections)[number];

export type PdcStatus = "held" | "deposited" | "cleared" | "bounced" | "cancelled";

/**
 * A cheque we received waits, goes to the bank and brings money or bounces. One
 * we wrote only waits until the bank pays it or returns it, so it is never
 * "deposited" (some from before are; they read as issued). The key of
 * `StatusBadge` and of the list's filter.
 */
export function chequeStatus({ direction, status }: { direction: PdcDirection; status: PdcStatus }) {
  if (direction === "receivable") return status;
  return ({ held: "issued", deposited: "issued", cleared: "paid", bounced: "returned", cancelled: "cancelled" } as const)[status];
}

export const pdcInputSchema = z.object({
  version: versionInput,
  direction: z.enum(pdcDirections),
  chequeNumber: z.string().trim().min(1, "Enter the cheque number").max(60),
  issueDate: z.iso.date("Enter a valid date"),
  maturityDate: z.iso.date("Enter a valid cheque date"),
  customerId: z.string().trim().optional().default(""),
  supplierId: z.string().trim().optional().default(""),
  salesInvoiceId: z.string().trim().optional().default(""),
  purchaseInvoiceId: z.string().trim().optional().default(""),
  bankAccountId: z.string().trim().min(1, "Select the bank account"),
  amount: z.string().trim().min(1, "Enter cheque amount"),
  reference: z.string().trim().max(100).optional().default(""),
  notes: z.string().trim().max(500).optional().default(""),
}).superRefine((data, ctx) => {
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
  // Precision depends on the bank account's currency; the service checks it.
  const amount = ungroupNumber(data.amount ?? "");
  if (amount && (!/^\d+(\.\d+)?$/.test(amount) || Number(amount) <= 0)) {
    ctx.addIssue({ code: "custom", path: ["amount"], message: "Enter a valid positive cheque amount." });
  }
});

export type PdcInput = z.input<typeof pdcInputSchema>;
