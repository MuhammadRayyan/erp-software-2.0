/** Posted documents that can be deleted for good; the others are voided and keep their number. */
export const DELETABLE_TYPES = ["receipt", "supplier_payment", "customer_refund", "supplier_refund", "bank_transaction", "bank_transfer", "manual_journal"] as const;
export type DeletableType = (typeof DELETABLE_TYPES)[number];
export const DELETE_POSTED_TEXT = "It leaves your books. Its history keeps a copy; files attached to it are deleted.";
