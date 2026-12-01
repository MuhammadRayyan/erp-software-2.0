import type { SentEmailRelatedEntityType, SentEmailStatus } from "@/core/db/business-schema";

export type { SentEmailRelatedEntityType, SentEmailStatus };

export interface EmailRecipient {
  /** Display name (optional). */
  name?: string;
  /** Email address (required, lower-cased). */
  email: string;
}

export interface EmailAttachment {
  /** Filename shown to the recipient, e.g. "INV-00009.pdf". */
  filename: string;
  /** MIME type, defaults to application/pdf. */
  contentType?: string;
  /** Raw attachment bytes. */
  data: Uint8Array | Buffer;
  /** Content-ID for an image shown inside the message (referenced as src="cid:…"). */
  cid?: string;
}

export interface SendEmailInput {
  /** Sender address — defaults to the business sender identity. */
  from: EmailRecipient;
  /** Primary recipients. */
  to: EmailRecipient[];
  /** Carbon-copy recipients (optional). */
  cc?: EmailRecipient[];
  /** Blind-copy recipients (optional): receive the email without being shown to others. */
  bcc?: EmailRecipient[];
  /** Subject line. */
  subject: string;
  /** HTML body — rendered into the email body. */
  bodyHtml: string;
  /**
   * HTML kept in the Sent Emails log when it differs from what was sent
   * (e.g. inline images shown as data URLs instead of cid: references).
   */
  logBodyHtml?: string;
  /** Plain-text fallback body (optional). */
  bodyText?: string;
  /** Reply-to address (optional). */
  replyTo?: EmailRecipient | string;
  /** File attachments (optional). */
  attachments?: EmailAttachment[];
  /** Related entity (optional) for audit-log linking. */
  relatedEntityType?: SentEmailRelatedEntityType;
  relatedEntityId?: string;
  relatedDocumentNumber?: string;
}

export interface SendEmailResult {
  /** Generated UUID for the sent_emails row. */
  id: string;
  /** Generated RFC-2392 Message-ID value. */
  messageId: string;
  /** Final delivery status (sent/failed). */
  status: SentEmailStatus;
  /** Provider error message if status === "failed". */
  errorMessage?: string;
}

export interface SentEmailRow {
  id: string;
  messageId: string;
  fromAddress: string;
  toAddresses: string;
  ccAddresses: string;
  bccAddresses?: string;
  subject: string;
  bodyHtml: string;
  bodyText: string;
  status: SentEmailStatus;
  relatedEntityType: SentEmailRelatedEntityType | null;
  relatedEntityId: string | null;
  relatedDocumentNumber: string | null;
  attachmentFilename: string | null;
  attachmentSizeBytes: number | null;
  sentAt: string | null;
  errorMessage: string | null;
  createdBy: string;
  createdAt: string;
}

export interface BusinessEmailSettings {
  id: string;
  senderName: string | null;
  senderEmail: string | null;
  replyToEmail: string | null;
  smtpHost: string | null;
  smtpPort: number | null;
  smtpSecure: boolean;
  smtpUser: string | null;
  smtpPass: string | null;
  hasPassword?: boolean;
  isActive: boolean;
  lastTestedAt: string | null;
  lastTestStatus: "success" | "failed" | null;
  lastTestError: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface SaveEmailSettingsInput {
  senderName?: string | null;
  senderEmail?: string | null;
  replyToEmail?: string | null;
  smtpHost?: string | null;
  smtpPort?: number | null;
  smtpSecure?: boolean;
  smtpUser?: string | null;
  smtpPass?: string | null;
  isActive?: boolean;
}

export interface TestEmailInput {
  recipient: string;
  senderName?: string | null;
  senderEmail?: string | null;
  smtpHost?: string | null;
  smtpPort?: number | null;
  smtpSecure?: boolean;
  smtpUser?: string | null;
  smtpPass?: string | null;
}

/**
 * Driver interface — pluggable so production deployments can swap in a real
 * SMTP/Nodemailer driver without touching the service layer. The default
 * `LogDriver` records the email to the sent_emails audit table and returns
 * `status: "sent"` (simulated success — no transport in the demo env).
 */
export interface EmailDriver {
  readonly name: string;
  send(input: SendEmailInput): Promise<{ ok: true; messageId: string } | { ok: false; error: string }>;
}

