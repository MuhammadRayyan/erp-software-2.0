import { isPurchase } from "./document-capabilities";
import { isWithdrawn } from "./document-watermark";

/** The closing line every template starts with, written for customers. */
const STOCK_THANKS = /^thank you for your business[.!]?$/i;
export const isStockThanks = (text: string) => STOCK_THANKS.test(text.trim());

const TAKES_BACK = ["sales-credit-note", "customer-refund", "money-in", "money-out", "payslip", "employee-advance"];

/**
 * Whether we thank the reader of a document for his business: a customer who
 * buys from us. Not on what we buy or pay, not where we give money back, and
 * not on a paper that no longer counts. A closing line of the business's own
 * prints everywhere.
 */
export const thanksOn = (documentType: string, status?: string) => !isPurchase(documentType) && !TAKES_BACK.includes(documentType) && !isWithdrawn(status);
