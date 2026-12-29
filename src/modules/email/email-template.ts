import type { EmailRecipient } from "./email-types";
import type { PaymentState } from "./email-template-types";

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
  /** Where the money stands, on an invoice and a customer's statement. */
  payment?: PaymentState;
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
