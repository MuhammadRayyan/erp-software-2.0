import { formatMoney } from "@/core/format";
import type { EmailRecipient } from "./email-types";

/**
 * Default sender identity for outbound business emails. We deliberately do
 * not invent a fake domain — the local-part is `no-reply` and the domain is
 * `example.com` so audit-log viewers can tell this is a demo send. A real
 * deploy wires the business's configured sender identity in here.
 */
export function defaultSender(businessName: string): EmailRecipient {
  return { name: businessName, email: "no-reply@example.com" };
}

export interface DocumentEmailContext {
  businessName: string;
  documentName: string;
  documentNumber: string;
  documentDate: string;
  dueDate: string;
  customerName: string;
  total: string;
  balance: string | null;
  currency: string;
  /** True when a PDF is attached; controls the "attached" note in the body. */
  hasPdfAttachment: boolean;
}

/**
 * Default email subject for a sales invoice send. Format:
 * "Invoice INV-00009 from <Business Name>".
 */
export function defaultDocumentSubject(ctx: DocumentEmailContext): string {
  return `${ctx.documentName} ${ctx.documentNumber} from ${ctx.businessName}`;
}

export function defaultInvoiceSubject(ctx: DocumentEmailContext): string {
  return `${ctx.documentName} ${ctx.documentNumber} from ${ctx.businessName}`;
}

/**
 * Format money for an email body. Wraps `formatMoney` so the email body uses
 * the same currency rendering as the rest of the app — keeps the demo
 * consistent and avoids drift if formatMoney ever changes.
 */
export function emailMoney(minor: number, currency: string): string {
  return formatMoney(minor, currency);
}
