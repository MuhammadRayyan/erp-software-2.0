"use server";

import { z } from "zod";
import { requireApiAuth } from "@/core/auth/api-auth";
import { getDocumentPdfModule } from "@/core/permissions/document-pdf-access";
import { defaultSender } from "./email-template";
import { parseRecipientList, sendEmail } from "./email-service";
import { generateDocumentPdf } from "@/modules/document-templates/pdf-service";
import { EmailImageLimitError, emailHtmlToText, extractInlineImages, isEmptyEmailHtml, sanitizeEmailHtml } from "./email-html";
import { EMBEDDED_IMAGE_LIMITS } from "./email-image-limits";
import { renderEmail, textToEmailHtml } from "./email-layout";
import { getEmailStyle } from "./email-signature-service";
import { documentEmailLabel } from "./email-document-labels";
import { getEmailSettings } from "./email-settings-service";
import { describeSendFailure } from "./smtp-errors";

export type SendDocumentEmailResult =
  | { ok: true; emailId: string; status: "sent" | "failed"; errorMessage?: string; failureReason?: string }
  | { ok: false; error: string; fieldErrors?: Record<string, string[]> };

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const recipientList = (message: string) =>
  z
    .string()
    .trim()
    .optional()
    .default("")
    .refine((raw) => !raw || parseRecipientList(raw).every((r) => EMAIL_PATTERN.test(r.email)), message);

const sendDocumentEmailSchema = z.object({
  to: z
    .string()
    .trim()
    .min(1, "Enter at least one recipient.")
    .refine((raw) => {
      const recipients = parseRecipientList(raw);
      return recipients.length > 0 && recipients.every((r) => EMAIL_PATTERN.test(r.email));
    }, "Enter valid email addresses separated by commas."),
  cc: recipientList("Enter valid Cc addresses separated by commas."),
  bcc: recipientList("Enter valid Bcc addresses separated by commas."),
  /** Send a hidden copy to the signed-in user. */
  sendCopyToMe: z.boolean().default(false),
  subject: z.string().trim().min(1, "Subject is required.").max(200, "Subject is too long."),
  /** The message (and signature) as written in the compose editor. */
  messageHtml: z.string().max(950_000, "The message is too long. Use fewer or smaller images."),
  attachPdf: z.boolean().default(true),
});

/**
 * Server action invoked by the "Email" modal on the document view. Validates
 * the form, generates the PDF attachment (if requested), composes the email,
 * and hands off to `sendEmail` for persistence + driver dispatch.
 */
export async function sendDocumentEmailAction(
  businessId: string,
  documentType: string,
  documentId: string,
  documentNumber: string,
  input: unknown,
): Promise<SendDocumentEmailResult> {
  const requiredModule = getDocumentPdfModule(documentType);
  if (!requiredModule) {
    return { ok: false, error: "Unsupported document type" };
  }

  // Use requireApiAuth to resolve and verify access for the specific document's module
  // Since server actions run on POST, we pass a dummy Request object.
  const req = new Request("http://localhost/api/dummy", { method: "POST" });
  const { session, access, error: authError } = await requireApiAuth(req, {
    businessId,
    module: requiredModule,
  });
  if (authError || !session || !access) {
    return { ok: false, error: "Unauthorized" };
  }

  const parsed = sendDocumentEmailSchema.safeParse(input);
  if (!parsed.success) {
    return {
      ok: false,
      error: "Check the highlighted fields.",
      fieldErrors: z.flattenError(parsed.error).fieldErrors,
    };
  }

  const to = parseRecipientList(parsed.data.to);
  const cc = parsed.data.cc ? parseRecipientList(parsed.data.cc) : [];
  const bcc = parsed.data.bcc ? parseRecipientList(parsed.data.bcc) : [];
  if (parsed.data.sendCopyToMe && session.user.email) {
    const self = session.user.email.toLowerCase();
    if (![...to, ...cc, ...bcc].some((r) => r.email === self)) bcc.push({ email: self });
  }

  let messageHtml: string;
  try {
    // Uploaded images (e.g. in the signature) are allowed, within limits.
    messageHtml = sanitizeEmailHtml(parsed.data.messageHtml, { embeddedImages: EMBEDDED_IMAGE_LIMITS });
  } catch (error) {
    if (error instanceof EmailImageLimitError) {
      return { ok: false, error: error.message, fieldErrors: { messageHtml: [error.message] } };
    }
    throw error;
  }
  if (isEmptyEmailHtml(messageHtml)) {
    return { ok: false, error: "Write a message before sending.", fieldErrors: { messageHtml: ["Write a message before sending."] } };
  }

  let attachment:
    | { filename: string; data: Buffer; contentType: string; }
    | undefined;
    
  if (parsed.data.attachPdf) {
    try {
      const { pdf, filename } = await generateDocumentPdf(
        businessId,
        session.user.id,
        access.business.name,
        access.business.currency,
        documentType,
        documentId
      );
      attachment = {
        filename,
        data: pdf,
        contentType: "application/pdf",
      };
    } catch (error) {
      return {
        ok: false,
        error:
          error instanceof Error
            ? `PDF generation failed: ${error.message}`
            : "PDF generation failed.",
      };
    }
  }

  // Determine entity type for the email relationship (replace ALL hyphens so
  // e.g. "sales-credit-note" → "sales_credit_note", not "sales_credit-note").
  const entityType = documentType.replaceAll("-", "_") as any;

  try {
    const logBodyHtml = renderEmail(getEmailStyle(businessId, session.user.id), {
      businessName: access.business.name,
      documentLabel: documentEmailLabel(documentType),
      documentNumber,
      messageHtml,
      attachmentName: attachment?.filename ?? null,
    });
    // Uploaded images travel inside the email as inline attachments (cid:).
    const inline = extractInlineImages(logBodyHtml);
    const result = await sendEmail(businessId, session.user.id, {
      from: defaultSender(access.business.name),
      to,
      cc,
      bcc,
      subject: parsed.data.subject,
      bodyHtml: inline.html,
      logBodyHtml,
      bodyText: emailHtmlToText(messageHtml),
      attachments: [...(attachment ? [attachment] : []), ...inline.attachments],
      relatedEntityType: entityType,
      relatedEntityId: documentId,
      relatedDocumentNumber: documentNumber,
    });
    const status: "sent" | "failed" = result.status === "sent" || result.status === "delivered" ? "sent" : "failed";
    let failureReason: string | undefined;
    if (status === "failed") {
      const settings = getEmailSettings(businessId);
      failureReason = describeSendFailure(result.errorMessage, {
        host: settings.smtpHost ?? "the mail server",
        port: settings.smtpPort ?? 587,
        secure: Boolean(settings.smtpSecure),
        user: settings.smtpUser,
      });
    }
    return {
      ok: true,
      emailId: result.id,
      status,
      errorMessage: result.errorMessage,
      failureReason,
    };
  } catch (error) {
    return {
      ok: false,
      error: error instanceof Error ? error.message : "Failed to send email.",
    };
  }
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
    return { error: error instanceof Error ? error.message : "Failed to save email template." };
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
    return { error: error instanceof Error ? error.message : "Failed to reset email template." };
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

  const req = new Request("http://localhost/api/dummy", { method: "POST" });
  const { session, access, error: authError } = await requireApiAuth(req, {
    businessId,
    module: "sales",
  });
  if (authError || !session || !access) {
    throw new Error("Unauthorized");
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

      if (res.ok && res.status === "sent") {
        result.sentCount++;
      } else {
        result.failedCount++;
        result.errors.push({
          id: documentId,
          number: record.invoice.invoiceNumber,
          error: res.ok ? (res.errorMessage || "Send failed") : res.error,
        });
      }
    } catch (err) {
      result.failedCount++;
      result.errors.push({
        id: documentId,
        error: err instanceof Error ? err.message : "Failed to send email",
      });
    }
  }

  return result;
}

