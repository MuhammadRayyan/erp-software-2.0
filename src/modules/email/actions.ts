"use server";

import { actionErrorMessage } from "@/lib/action-result";
import { requireActionAuth } from "@/core/auth/api-auth";
import { getDocumentPdfModule } from "@/core/permissions/document-pdf-access";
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
  skippedCount: number;
  failedCount: number;
  errors: { id: string; number?: string; error: string }[];
};

export async function batchSendDocumentEmailsAction(
  businessId: string,
  documentType: "sales-invoice",
  documentIds: string[],
  options?: {
    customNote?: string;
    attachPdf?: boolean;
  }
): Promise<BatchEmailResult> {
  const { getInvoice } = await import("@/modules/sales-invoices/invoice-service");
  const { buildDocumentEmailContext, buildDocumentEmailDefaults } = await import("./email-defaults");

  const { session, access, error: authError } = await requireActionAuth({
    businessId,
    module: "sales",
    action: "export",
  });
  if (authError || !session || !access) {
    throw new Error("Unauthorized");
  }
  // Emailing documents switched off for the account: nothing is sent (each send would refuse too).
  if (!access.features["email.send_documents"]) {
    return { sentCount: 0, skippedCount: 0, failedCount: documentIds.length, errors: documentIds.map((id) => ({ id, error: ACCOUNT_FEATURE_OFF_MESSAGE })) };
  }

  const result: BatchEmailResult = { sentCount: 0, skippedCount: 0, failedCount: 0, errors: [] };
  const attachPdf = options?.attachPdf ?? true;

  for (const documentId of documentIds) {
    try {
      const record = getInvoice(businessId, session.user.id, documentId);
      if (!record) {
        result.failedCount++;
        result.errors.push({ id: documentId, error: "Invoice not found" });
        continue;
      }

      const email = record.customer.email?.trim();
      if (!email) {
        result.skippedCount++;
        result.errors.push({ id: documentId, number: record.invoice.invoiceNumber, error: "Customer has no email address" });
        continue;
      }

      const context = buildDocumentEmailContext(
        access.business.name,
        "Invoice",
        {
          currencyCode: record.invoice.currencyCode,
          documentNumber: record.invoice.invoiceNumber,
          documentDate: record.invoice.invoiceDate,
          dueDate: record.invoice.dueDate,
          partyName: record.customer.name,
          totalMinor: record.invoice.totalMinor,
          documentStatus: record.invoice.documentStatus,
          balanceMinor: record.balanceMinor,
        },
        email
      );

      const defaults = buildDocumentEmailDefaults(context, email, {
        businessId,
        userId: session.user.id,
        templateType: "sales-invoice",
      });
      // The note goes between the message and the signature, as plain text.
      const note = options?.customNote ? textToEmailHtml(options.customNote) : "";

      const res = await sendDocumentEmailAction(
        businessId,
        documentType,
        documentId,
        record.invoice.invoiceNumber,
        {
          to: email,
          subject: defaults.subject,
          messageHtml: `${defaults.messageHtml}${note}${defaults.signatureHtml}`,
          attachPdf,
        }
      );

      if (!res.error && res.status === "sent") {
        result.sentCount++;
      } else {
        result.failedCount++;
        result.errors.push({
          id: documentId,
          number: record.invoice.invoiceNumber,
          error: res.error ?? (res.errorMessage || "Send failed"),
        });
      }
    } catch (err) {
      result.failedCount++;
      result.errors.push({
        id: documentId,
        error: actionErrorMessage(err, "Failed to send email"),
      });
    }
  }

  return result;
}

