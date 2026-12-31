import type { DeletableType } from "./deletable";

/** What leaves the books on a day that its window shows. */
export type VoidDayType = DeletableType | "sales_invoice" | "purchase_invoice" | "sales_credit_note" | "debit_note" | "delivery_note" | "goods_receipt" | "stock_adjustment";
export type VoidDayView = { day: string; earliest: string; latest: string; /** Its own day is open. */ own: boolean; /** Why it isn't its own day. */ why: string | null };
