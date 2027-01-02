/** Posted documents that can be deleted for good; the others are cancelled first (`CANCELLED_TYPES`). */
export const DELETABLE_TYPES = ["receipt", "supplier_payment", "customer_refund", "supplier_refund", "bank_transaction", "bank_transfer", "manual_journal"] as const;
export type DeletableType = (typeof DELETABLE_TYPES)[number];
/** Documents that are cancelled first and can then be deleted (`delete-cancelled-service.ts`). */
export const CANCELLED_TYPES = ["sales_invoice", "sales_credit_note", "delivery_note", "purchase_invoice", "debit_note", "goods_receipt", "stock_adjustment"] as const;
export type CancelledType = (typeof CANCELLED_TYPES)[number];
export const DELETE_CANCELLED_TEXT = "It goes for good, and so do the links to it. Its history keeps a copy, under Deleted documents in the activity log; files attached to it are deleted.";
/** Of a void one, which left the books before. */
export const DELETE_VOID_TEXT = "Its history keeps a copy; files attached to it are deleted.";
export const DELETE_POSTED_TEXT = `It leaves your books. ${DELETE_VOID_TEXT}`;
