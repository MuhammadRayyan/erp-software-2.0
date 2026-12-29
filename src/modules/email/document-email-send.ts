import { getBusinessAccess } from "@/core/permissions/permissions";
import { accountReadOnlyMessage } from "@/core/admin/plans";
import { ACCOUNT_FEATURE_OFF_MESSAGE } from "@/core/permissions/account-features";
import "server-only";
import type { ActionResult } from "@/lib/action-result";
import { z } from "zod";
import { parseRecipientList, sendEmail } from "./email-service";
import { defaultSender } from "./email-template";
import { generateDocumentPdf } from "@/modules/document-templates/pdf-service";
import { statementOptions } from "@/modules/document-templates/statement-data";
import { EmailImageLimitError, emailHtmlToText, extractInlineImages, isEmptyEmailHtml, sanitizeEmailHtml } from "./email-html";
import { EMBEDDED_IMAGE_LIMITS } from "./email-image-limits";
import { renderEmail } from "./email-layout";
import { getEmailStyle } from "./email-signature-service";
import { documentEmailLabel } from "./email-document-labels";
import { getEmailSettings, isEmailConnected } from "./email-settings-service";
import { EMAIL_NOT_CONNECTED } from "./email-driver";
import { checkDocumentEmail } from "./document-email-check";
import { leftoverField, leftoverMessage } from "./email-template-types";
import { getBusinessDb } from "@/core/db/business";
import { describeSendFailure } from "./smtp-errors";
import { getEmailAttachmentLimit } from "./attachment-limit-service";
import { formatFileSize } from "./attachment-rules";

/** No `error` means the message was handed to the mail server; `status` says whether it accepted it. */
export type SendDocumentEmailResult = ActionResult<{
  emailId: string;
  status: "sent" | "failed";
  errorMessage?: string;
  failureReason?: string;
}>;

/** Under this no mail server objects, so it isn't asked. */
const ASK_LIMIT_ABOVE_BYTES = 8 * 1024 * 1024;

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
  /** A statement's period and currency, as in its PDF link. */
  statement: z.object({ from: z.string().optional(), to: z.string().optional(), currency: z.string().optional() }).optional(),
});

/**
 * Server action invoked by the "Email" modal on the document view. Validates
 * the form, generates the PDF attachment (if requested), composes the email,
 * and hands off to `sendEmail` for persistence + driver dispatch.
 */
/** Who is sending, resolved by the caller's permission check. */
export type DocumentEmailContext = { userId: string; userEmail: string | null | undefined; businessName: string; businessCurrency: string };

/** A file added in the compose window: passed to the mail server, never stored. */
export type ExtraAttachment = { filename: string; data: Buffer; contentType: string };

/**
 * Validates the compose form, makes the PDF (if attached), checks the
 * attachments against the mail server's limit, composes the email and hands
 * it to `sendEmail`, which records it in Sent Emails.
 */
export async function sendDocumentEmail(
  context: DocumentEmailContext,
  businessId: string,
  documentType: string,
  documentId: string,
  documentNumber: string,
  input: unknown,
  extraAttachments: ExtraAttachment[] = [],
): Promise<SendDocumentEmailResult> {
  // Read-only account (trial ended or switched by the platform admin): say so instead of failing later.
  const access = getBusinessAccess(businessId, context.userId);
  if (access?.readOnly) return { error: accountReadOnlyMessage(access.account) };
  // Emailing documents switched off for the account: say so before making the PDF (sendEmail refuses too).
  if (access && !access.features["email.send_documents"]) return { error: ACCOUNT_FEATURE_OFF_MESSAGE };
  // What the paper is today, whatever the page that was open still says.
  const paper = checkDocumentEmail(getBusinessDb(businessId, context.userId).sqlite, documentType, documentId);
  if (paper?.refusal) return { error: paper.refusal };
  if (paper) documentNumber = paper.number;
  if (!isEmailConnected(businessId, context.userId)) return { error: EMAIL_NOT_CONNECTED };
  const parsed = sendDocumentEmailSchema.safeParse(input);
  if (!parsed.success) {
    return {
      error: "Check the highlighted fields.",
      fieldErrors: z.flattenError(parsed.error).fieldErrors,
    };
  }

  const to = parseRecipientList(parsed.data.to);
  const cc = parsed.data.cc ? parseRecipientList(parsed.data.cc) : [];
  const bcc = parsed.data.bcc ? parseRecipientList(parsed.data.bcc) : [];
  if (parsed.data.sendCopyToMe && context.userEmail) {
    const self = context.userEmail.toLowerCase();
    if (![...to, ...cc, ...bcc].some((r) => r.email === self)) bcc.push({ email: self });
  }

  let messageHtml: string;
  try {
    // Uploaded images (e.g. in the signature) are allowed, within limits.
    messageHtml = sanitizeEmailHtml(parsed.data.messageHtml, { embeddedImages: EMBEDDED_IMAGE_LIMITS });
  } catch (error) {
    if (error instanceof EmailImageLimitError) {
      return { error: error.message, fieldErrors: { messageHtml: [error.message] } };
    }
    throw error;
  }
  if (isEmptyEmailHtml(messageHtml)) {
    return { error: "Write a message before sending.", fieldErrors: { messageHtml: ["Write a message before sending."] } };
  }
  const inSubject = leftoverField(parsed.data.subject);
  const inMessage = leftoverField(emailHtmlToText(messageHtml));
  if (inSubject || inMessage) {
    const message = leftoverMessage((inSubject ?? inMessage)!);
    return { error: message, fieldErrors: inSubject ? { subject: [message] } : { messageHtml: [message] } };
  }

  let attachment:
    | { filename: string; data: Buffer; contentType: string; }
    | undefined;
    
  if (parsed.data.attachPdf) {
    try {
      const { pdf, filename } = await generateDocumentPdf(
        businessId,
        context.userId,
        context.businessName,
        context.businessCurrency,
        documentType,
        documentId,
        parsed.data.statement && statementOptions(parsed.data.statement),
      );
      attachment = {
        filename,
        data: pdf,
        contentType: "application/pdf",
      };
    } catch (error) {
      return {
        error:
          error instanceof Error
            ? `PDF generation failed: ${error.message}`
            : "PDF generation failed.",
      };
    }
  }

  const total = extraAttachments.reduce((sum, file) => sum + file.data.byteLength, attachment?.data.byteLength ?? 0);
  // A PDF alone is seldom large, but one with many pictures can be.
  if (extraAttachments.length || total > ASK_LIMIT_ABOVE_BYTES) {
    const limit = await getEmailAttachmentLimit(businessId, context.userId);
    if (total > limit.maxBytes) {
      return { error: `The attachments come to ${formatFileSize(total)}; your mail server accepts up to ${formatFileSize(limit.maxBytes)}. ${extraAttachments.length ? "Remove some files" : "Take some images out of the document"} and send again.` };
    }
  }

  // Determine entity type for the email relationship (replace ALL hyphens so
  // e.g. "sales-credit-note" → "sales_credit_note", not "sales_credit-note").
  const entityType = documentType.replaceAll("-", "_") as any;

  try {
    const logBodyHtml = renderEmail(getEmailStyle(businessId, context.userId), {
      businessName: context.businessName,
      documentLabel: documentEmailLabel(documentType),
      documentNumber,
      messageHtml,
      attachmentName: [attachment?.filename, ...extraAttachments.map((file) => file.filename)].filter(Boolean).join(", ") || null,
    });
    // Uploaded images travel inside the email as inline attachments (cid:).
    const inline = extractInlineImages(logBodyHtml);
    const result = await sendEmail(businessId, context.userId, {
      from: defaultSender(context.businessName),
      to,
      cc,
      bcc,
      subject: parsed.data.subject,
      bodyHtml: inline.html,
      logBodyHtml,
      bodyText: emailHtmlToText(messageHtml),
      attachments: [...(attachment ? [attachment] : []), ...extraAttachments, ...inline.attachments],
      relatedEntityType: entityType,
      relatedEntityId: documentId,
      relatedDocumentNumber: documentNumber,
    });
    const status: "sent" | "failed" = result.status === "sent" || result.status === "delivered" ? "sent" : "failed";
    let failureReason: string | undefined;
    if (status === "failed") {
      const settings = getEmailSettings(businessId, context.userId);
      failureReason = describeSendFailure(result.errorMessage, {
        host: settings.smtpHost ?? "the mail server",
        port: settings.smtpPort ?? 587,
        secure: Boolean(settings.smtpSecure),
        user: settings.smtpUser,
      });
    }
    return {
      emailId: result.id,
      status,
      errorMessage: result.errorMessage,
      failureReason,
    };
  } catch (error) {
    return {
      error: error instanceof Error ? error.message : "Failed to send email.",
    };
  }
}

