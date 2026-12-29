"use server";

import { actionErrorMessage } from "@/lib/action-result";
import { requireActionAuth } from "@/core/auth/api-auth";
import { getDocumentPdfModule } from "@/core/permissions/document-pdf-access";
import { hasActionPermission } from "@/core/permissions/permissions";
import { ACCOUNT_FEATURE_OFF_MESSAGE } from "@/core/permissions/account-features";
import { textToEmailHtml } from "./email-layout";
import { sendDocumentEmail, type SendDocumentEmailResult } from "./document-email-send";
import { getEmailAttachmentLimit } from "./attachment-limit-service";
import type { EmailAttachmentLimit } from "./attachment-rules";

export type { SendDocumentEmailResult };

/** The "Email" window on a document page, without added files (see the email route for those). */
export async function sendDocumentEmailAction(
  businessId: string,
  documentType: string,
  documentId: string,
  documentNumber: string,
  input: unknown,
): Promise<SendDocumentEmailResult> {
  const requiredModule = getDocumentPdfModule(documentType);
  if (!requiredModule) return { error: "Unsupported document type" };
  // Emailing a document sends it outside the business: the same right as downloading its PDF.
  const { session, access, error: authError } = await requireActionAuth({ businessId, module: requiredModule, action: "export" });
  if (authError || !session || !access) return { error: "Unauthorized" };
  return sendDocumentEmail(
    { userId: session.user.id, userEmail: session.user.email, businessName: access.business.name, businessCurrency: access.business.currency },
    businessId, documentType, documentId, documentNumber, input,
  );
}

/** How much can be attached to an email from this business (asked when the compose window opens). */
export async function getEmailAttachmentLimitAction(businessId: string): Promise<EmailAttachmentLimit> {
  const { session, error: authError } = await requireActionAuth({ businessId });
  if (authError || !session) return { maxBytes: 0, source: "default" };
  return getEmailAttachmentLimit(businessId, session.user.id);
}

export async function saveEmailTemplateAction(
  businessId: string,
  templateType: string,
  subject: string,
  body: string
) {
  const { requirePermission } = await import("@/core/permissions/require-module");
  const { revalidatePath } = await import("next/cache");
  const { saveEmailTemplate } = await import("./email-template-service");

  try {
    const { user } = await requirePermission(businessId, "settings", "edit");
    const template = saveEmailTemplate(businessId, user.id, templateType, { subject, body });
    revalidatePath(`/b/${businessId}/settings/email`);
    return { data: template };
  } catch (error) {
    return { error: actionErrorMessage(error, "Failed to save email template.") };
  }
}

export async function resetEmailTemplateAction(businessId: string, templateType: string) {
  const { requirePermission } = await import("@/core/permissions/require-module");
  const { revalidatePath } = await import("next/cache");
  const { resetEmailTemplate } = await import("./email-template-service");

  try {
    const { user } = await requirePermission(businessId, "settings", "edit");
    const template = resetEmailTemplate(businessId, user.id, templateType);
    revalidatePath(`/b/${businessId}/settings/email`);
    return { data: template };
  } catch (error) {
    return { error: actionErrorMessage(error, "Failed to reset email template.") };
  }
}

export type BatchEmailResult = {
  sentCount: number;
  /** What was not sent, by number, and why. */
  notSent: { number: string; error: string }[];
  error?: string;
};

/** Which of the chosen invoices can't be emailed, and why, for the window before it sends; and whether anything can. */
export async function checkInvoiceEmailsAction(businessId: string, invoiceIds: string[]): Promise<{ error?: string; leftOut?: Record<string, string>; connected?: boolean; canConnect?: boolean }> {
  const { session, access, error } = await requireActionAuth({ businessId, module: "sales", action: "export" });
  if (error || !session || !access) return { error: "Unauthorized" };
  const { getBusinessDb } = await import("@/core/db/business");
  const { invoicesLeftOut } = await import("./document-email-check");
  const { isEmailConnected } = await import("./email-settings-service");
  return {
    leftOut: Object.fromEntries(invoicesLeftOut(getBusinessDb(businessId, session.user.id).sqlite, invoiceIds)),
    connected: isEmailConnected(businessId, session.user.id),
    canConnect: access.membership.role === "administrator" && hasActionPermission(businessId, session.user.id, "settings", "edit"),
  };
}

/** Emails each invoice to its customer. Drafts, void and cancelled ones are left out here too, whatever the window that was open said. */
export async function batchSendInvoiceEmailsAction(
  businessId: string,
  invoiceIds: string[],
  options?: { customNote?: string; attachPdf?: boolean },
): Promise<BatchEmailResult> {
  const { getBusinessDb } = await import("@/core/db/business");
  const { getInvoice } = await import("@/modules/sales-invoices/invoice-service");
  const { buildDocumentEmailContext, buildDocumentEmailDefaults } = await import("./email-defaults");
  const { invoicesLeftOut } = await import("./document-email-check");

  const { session, access, error: authError } = await requireActionAuth({ businessId, module: "sales", action: "export" });
  if (authError || !session || !access) return { sentCount: 0, notSent: [], error: "Unauthorized" };
  // Emailing documents switched off for the account: nothing is sent (each send would refuse too).
  if (!access.features["email.send_documents"]) return { sentCount: 0, notSent: [], error: ACCOUNT_FEATURE_OFF_MESSAGE };

  const leftOut = invoicesLeftOut(getBusinessDb(businessId, session.user.id).sqlite, invoiceIds);
  const result: BatchEmailResult = { sentCount: 0, notSent: [] };
  for (const id of invoiceIds) {
    let number = "";
    try {
      const record = getInvoice(businessId, session.user.id, id);
      if (!record) {
        result.notSent.push({ number: "An invoice", error: "no longer exists" });
        continue;
      }
      const { invoice, customer } = record;
      number = invoice.invoiceNumber;
      const why = leftOut.get(id);
      if (why) {
        result.notSent.push({ number, error: why });
        continue;
      }
      const email = customer.email!.trim();
      const context = buildDocumentEmailContext(access.business.name, "Invoice", {
        currencyCode: invoice.currencyCode,
        documentNumber: number,
        documentDate: invoice.invoiceDate,
        dueDate: invoice.dueDate,
        partyName: customer.name,
        totalMinor: invoice.totalMinor,
        documentStatus: invoice.documentStatus,
        balanceMinor: record.balanceMinor,
      }, email);
      const defaults = buildDocumentEmailDefaults(context, email, { businessId, userId: session.user.id, templateType: "sales-invoice" });
      // The note goes between the message and the signature, as plain text.
      const note = options?.customNote ? textToEmailHtml(options.customNote) : "";
      const sent = await sendDocumentEmailAction(businessId, "sales-invoice", id, number, {
        to: email,
        subject: defaults.subject,
        messageHtml: `${defaults.messageHtml}${note}${defaults.signatureHtml}`,
        attachPdf: options?.attachPdf ?? true,
      });
      if (!sent.error && sent.status === "sent") result.sentCount += 1;
      else result.notSent.push({ number, error: sent.error ?? sent.failureReason ?? "The mail server didn't accept the message." });
    } catch (err) {
      result.notSent.push({ number: number || "An invoice", error: actionErrorMessage(err, "It couldn't be sent.") });
    }
  }
  return result;
}
