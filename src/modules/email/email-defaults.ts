import { getBusinessDb } from "@/core/db/business";
import { formatMoney, getBusinessTodayIso } from "@/core/format";
import { getBusinessAccess, hasActionPermission } from "@/core/permissions/permissions";
import { documentDates } from "@/modules/business-profile/document-dates";
import { defaultDocumentSubject, type DocumentEmailContext } from "./email-template";
import { DEFAULT_TEMPLATES, PAYMENT_TEXT, getEmailTemplate, interpolateEmailTemplate, templateForState, type PaymentState } from "./email-template-service";
import { isEmailConnected } from "./email-settings-service";
import { textToEmailHtml } from "./email-layout";
import { defaultSignatureHtml, getEmailStyle, resolveEmailSignature } from "./email-signature-service";
import type { EmailStyle } from "./email-layout";

export type DocumentEmailSourceData = {
  currencyCode: string;
  documentNumber: string;
  documentDate: string;
  dueDate: string;
  partyName: string;
  totalMinor: number;
  balanceMinor?: number; // Used for invoices if posted
  documentStatus?: string; // Used for invoices
};

/** What an invoice's text says about money: a draft asks for none, a paid one thanks. */
const paymentStateOf = (source: DocumentEmailSourceData): PaymentState | undefined =>
  source.documentStatus === undefined ? undefined : source.documentStatus !== "posted" ? "draft" : (source.balanceMinor ?? 0) > 0 ? "open" : "paid";

export function buildDocumentEmailContext(
  businessName: string,
  documentName: string,
  source: DocumentEmailSourceData,
  toEmail: string
): DocumentEmailContext & { to: string; balance: string | null } {
  const currency = source.currencyCode;
  const documentNumber = source.documentNumber;
  const documentDate = source.documentDate;
  const dueDate = source.dueDate;
  const customerName = source.partyName;
  const totalMinor = source.totalMinor;
  const balance = source.documentStatus === "posted" ? formatMoney(source.balanceMinor ?? 0, currency) : null;

  return {
    businessName,
    documentName,
    documentNumber,
    // Written in the business's date format by buildDocumentEmailDefaults.
    documentDate: documentDate || "-",
    dueDate,
    customerName,
    total: formatMoney(totalMinor, currency),
    balance,
    payment: paymentStateOf(source),
    currency,
    hasPdfAttachment: true,
    to: toEmail,
  };
}

/** Which saved email template a document uses, from its display name. */
export function resolveTemplateType(documentName: string): string {
  const norm = documentName.toLowerCase();
  if (norm.includes("pro forma")) return norm.includes("supplier") ? "purchase-proforma" : "sales-proforma";
  if (norm.includes("credit note")) return "sales-credit-note";
  if (norm.includes("debit note")) return "debit-note";
  if (norm.includes("quote")) return norm.includes("purchase") ? "purchase-quote" : "sales-quote";
  if (norm.includes("order")) return norm.includes("purchase") ? "purchase-order" : "sales-order";
  if (norm.includes("delivery")) return "delivery-note";
  if (norm.includes("statement")) return "customer-statement";
  if (norm.includes("receipt")) return "receipt";
  return "sales-invoice";
}

export interface DocumentEmailDefaults {
  /** Shown in the email header (and the compose preview). */
  businessName: string;
  to: string;
  subject: string;
  /** The message as editable HTML (from the saved or default template). */
  messageHtml: string;
  /** Signature added below the message: personal, else business, else a simple sign-off. */
  signatureHtml: string;
  /** How the email will look, for the compose preview. */
  emailStyle: EmailStyle;
  /** Whether an email would leave at all; false: the window says so before anything is written. */
  connected: boolean;
  /** This person can connect it themselves (an administrator with Settings). */
  canConnect: boolean;
}

const CLOSING = /\n\s*\n\s*(best regards|kind regards|warm regards|regards|best wishes|sincerely|yours sincerely|yours faithfully|many thanks|thanks|cheers),?[ \t]*(\n[^\n]*)?\s*$/i;

/**
 * Templates saved before signatures existed end with their own sign-off
 * ("Best regards,\nAcme LLC"). The signature now follows the message, so that
 * closing is dropped to avoid signing twice.
 */
export function stripTemplateClosing(body: string): string {
  return body.replace(/\r\n/g, "\n").replace(CLOSING, "").trimEnd();
}

/**
 * Pre-filled subject, message and signature for the compose window. Uses the
 * business's saved template for this document type (or the built-in one).
 */
export function buildDocumentEmailDefaults(
  ctx: DocumentEmailContext,
  toEmail: string,
  options: { businessId: string; userId: string; templateType?: string },
): DocumentEmailDefaults {
  const type = options.templateType || resolveTemplateType(ctx.documentName);
  let template: { subject: string; body: string } | null = null;
  try {
    template = getEmailTemplate(options.businessId, options.userId, type);
  } catch {
    template = null;
  }
  const source = templateForState(type, template ?? DEFAULT_TEMPLATES[type] ?? {
    subject: defaultDocumentSubject(ctx),
    body: "Hello {{customer_name}},\n\nPlease find {{document_number}} attached.",
  }, ctx.payment);
  const writeDate = documentDates(getBusinessDb(options.businessId, options.userId).sqlite);
  // Anything but a plain date, such as "-", stays as it is.
  const dateText = (value: string) => (/^\d{4}-\d{2}-\d{2}$/.test(value) ? writeDate(value) : value);
  // "-" stands for a document without that date.
  const dueDate = /^\d{4}-/.test(ctx.dueDate) ? ctx.dueDate : "";
  const paymentStatus = !ctx.payment ? "" : ctx.payment === "open" ? PAYMENT_TEXT.open(ctx.balance ?? ctx.total, dueDate && writeDate(dueDate), dueDate < getBusinessTodayIso()) : PAYMENT_TEXT[ctx.payment];
  const interpolated = interpolateEmailTemplate(source, {
    customerName: ctx.customerName,
    documentNumber: ctx.documentNumber,
    businessName: ctx.businessName,
    total: ctx.total,
    balance: ctx.balance,
    documentDate: dateText(ctx.documentDate),
    dueDate: dateText(ctx.dueDate),
    paymentStatus,
    currency: ctx.currency,
  });
  let signatureHtml: string;
  try {
    signatureHtml = resolveEmailSignature(options.businessId, options.userId, ctx.businessName).html;
  } catch {
    signatureHtml = defaultSignatureHtml(ctx.businessName);
  }
  let emailStyle: EmailStyle = "plain";
  try {
    emailStyle = getEmailStyle(options.businessId, options.userId);
  } catch {
    emailStyle = "plain";
  }
  const access = getBusinessAccess(options.businessId, options.userId);
  return {
    emailStyle,
    connected: isEmailConnected(options.businessId, options.userId),
    canConnect: access?.membership.role === "administrator" && hasActionPermission(options.businessId, options.userId, "settings", "edit"),
    businessName: ctx.businessName,
    to: toEmail,
    subject: interpolated.subject,
    messageHtml: textToEmailHtml(stripTemplateClosing(interpolated.body)),
    signatureHtml,
  };
}
