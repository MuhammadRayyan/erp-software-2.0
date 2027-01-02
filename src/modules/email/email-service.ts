import { getDocumentPdfModule } from "@/core/permissions/document-pdf-access";
import { assertAccountFeature, getBusinessAccess, hasActionPermission } from "@/core/permissions/permissions";
import { assertAccountWritable, assertMutationPermission } from "@/core/permissions/mutation-permissions";
import { randomUUID } from "node:crypto";
import { getBusinessDb } from "@/core/db/business";
import { recordActivity } from "@/modules/activity-log/activity-log-service";
import { getEmailDriver, joinMailboxes } from "./email-driver";
import { openSecret, secretOwnerForBusiness } from "@/core/security/secret-box";
import { emailHtmlToText } from "./email-html";
import { leftoverField, leftoverMessage } from "./email-template-types";
import type { SentEmailRelatedEntityType } from "@/core/db/business-schema";
import type {
  EmailRecipient,
  SendEmailInput,
  SendEmailResult,
  SentEmailRow,
} from "./email-types";

type SentEmailSqlRow = {
  id: string;
  message_id: string;
  from_address: string;
  to_addresses: string;
  cc_addresses: string;
  bcc_addresses?: string | null;
  subject: string;
  body_html: string;
  body_text: string;
  status: string;
  related_entity_type: string | null;
  related_entity_id: string | null;
  related_document_number: string | null;
  attachment_filename: string | null;
  attachment_size_bytes: number | null;
  sent_at: string | null;
  error_message: string | null;
  created_by: string;
  created_at: string;
};

function toRow(row: SentEmailSqlRow): SentEmailRow {
  return {
    id: row.id,
    messageId: row.message_id,
    fromAddress: row.from_address,
    toAddresses: row.to_addresses,
    ccAddresses: row.cc_addresses ?? "",
    bccAddresses: row.bcc_addresses ?? "",
    subject: row.subject,
    bodyHtml: row.body_html,
    bodyText: row.body_text ?? "",
    status: row.status as SentEmailRow["status"],
    relatedEntityType: (row.related_entity_type ?? null) as SentEmailRow["relatedEntityType"],
    relatedEntityId: row.related_entity_id,
    relatedDocumentNumber: row.related_document_number,
    attachmentFilename: row.attachment_filename,
    attachmentSizeBytes: row.attachment_size_bytes,
    sentAt: row.sent_at,
    errorMessage: row.error_message,
    createdBy: row.created_by,
    createdAt: row.created_at,
  };
}

function canReadEmail(businessId: string, userId: string, row: SentEmailSqlRow) {
  const requiredModule = getDocumentPdfModule(row.related_entity_type?.replaceAll("_", "-") ?? "");
  return requiredModule
    ? hasActionPermission(businessId, userId, requiredModule, "view")
    : getBusinessAccess(businessId, userId)?.membership.role === "administrator";
}

/**
 * Send an email: validate input, persist a `queued` audit row, hand off to
 * the email driver, then mark the row `sent` (or `failed` if the driver
 * threw). The row is always persisted — even on failure — so the audit log
 * captures every attempt. The driver is pluggable via `getEmailDriver()`.
 *
 * Attachments are NOT stored in the DB (their bytes would balloon the table
 * fast). Instead we record the attachment filename + size in the audit row,
 * which is enough for the UI to render "PDF · 84 KB" on the sent-email list.
 *
 * Returns `{ id, messageId, status, errorMessage? }`.
 */
export async function sendEmail(
  businessId: string,
  userId: string,
  input: SendEmailInput,
): Promise<SendEmailResult> {
  assertMutationPermission(businessId, userId, getDocumentPdfModule(input.relatedEntityType?.replace(/_/g, "-") ?? "") ?? "settings", "export");
  // Sending is a change (it leaves the business and is logged): refused on a read-only account.
  assertAccountWritable(businessId, userId);
  // And while the platform admin has emailing documents off for the account. Platform emails
  // (invites, password resets, notices) go through system-email-service and are not affected.
  assertAccountFeature(businessId, userId, "email.send_documents");
  if (input.to.length === 0) throw new Error("At least one recipient is required.");
  if (!input.subject.trim()) throw new Error("Email subject is required.");
  if (!input.bodyHtml.trim()) throw new Error("Email body is required.");
  const leftover = leftoverField(input.subject) ?? leftoverField(emailHtmlToText(input.bodyHtml));
  if (leftover) throw new Error(leftoverMessage(leftover));

  const { sqlite } = getBusinessDb(businessId, userId);
  const id = randomUUID();

  // 1. Fetch business-specific email settings if configured
  type EmailSettingsSqlRow = {
    sender_name: string | null;
    sender_email: string | null;
    reply_to_email: string | null;
    smtp_host: string | null;
    smtp_port: number | null;
    smtp_secure: number;
    smtp_user: string | null;
    smtp_pass: string | null;
    is_active: number;
  };

  let settingsRow: EmailSettingsSqlRow | undefined;
  try {
    settingsRow = sqlite
      .prepare(
        `SELECT sender_name, sender_email, reply_to_email, smtp_host, smtp_port,
                smtp_secure, smtp_user, smtp_pass, is_active
         FROM email_settings
         WHERE id = 'default'
         LIMIT 1`,
      )
      .get() as EmailSettingsSqlRow | undefined;
  } catch {
    // If the database has not yet been migrated, continue gracefully
  }

  // 2. Resolve sender identity: custom business sender takes precedence if configured and active
  let resolvedFrom = input.from;
  if (settingsRow && Boolean(settingsRow.is_active) && settingsRow.sender_email?.trim()) {
    resolvedFrom = {
      name: settingsRow.sender_name?.trim() || input.from.name,
      email: settingsRow.sender_email.trim().toLowerCase(),
    };
  }

  const resolvedReplyTo =
    input.replyTo ||
    (settingsRow && Boolean(settingsRow.is_active) && settingsRow.reply_to_email?.trim()
      ? settingsRow.reply_to_email.trim()
      : undefined);

  const resolvedInput: SendEmailInput = {
    ...input,
    from: resolvedFrom,
    replyTo: resolvedReplyTo,
  };

  const toCsv = joinMailboxes(resolvedInput.to);
  const ccCsv = joinMailboxes(resolvedInput.cc ?? []);
  const bccCsv = joinMailboxes(resolvedInput.bcc ?? []);
  const fromDisplay = resolvedFrom.name
    ? `${resolvedFrom.name} <${resolvedFrom.email}>`
    : resolvedFrom.email;
  // The files shown in the log (names and total size only; the files are not
  // kept). Inline images (cid) are part of the message.
  const files = (resolvedInput.attachments ?? []).filter((item) => !item.cid);
  const attachment = files.length
    ? { filename: files.map((item) => item.filename).join("\n"), data: { byteLength: files.reduce((sum, item) => sum + item.data.byteLength, 0) } }
    : undefined;
  const createdAt = new Date().toISOString();

  // Insert the row with status="queued" first so the audit log captures the
  // attempt even if the driver throws. We re-UPDATE after the driver call.
  sqlite
    .prepare(
      `INSERT INTO sent_emails (
        id, message_id, from_address, to_addresses, cc_addresses,
        subject, body_html, body_text, status,
        related_entity_type, related_entity_id, related_document_number,
        attachment_filename, attachment_size_bytes, sent_at, error_message,
        created_by, created_at, bcc_addresses
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'queued', ?, ?, ?, ?, ?, NULL, NULL, ?, ?, ?)`,
    )
    .run(
      id,
      id, // messageId: use the row UUID as a stand-in until the driver returns one.
      fromDisplay,
      toCsv,
      ccCsv,
      resolvedInput.subject.trim(),
      resolvedInput.logBodyHtml ?? resolvedInput.bodyHtml,
      resolvedInput.bodyText ?? "",
      resolvedInput.relatedEntityType ?? null,
      resolvedInput.relatedEntityId ?? null,
      resolvedInput.relatedDocumentNumber ?? null,
      attachment?.filename ?? null,
      attachment ? attachment.data.byteLength : null,
      userId,
      createdAt,
      bccCsv,
    );

  const driver = getEmailDriver(
    settingsRow
      ? {
          smtpHost: settingsRow.smtp_host,
          smtpPort: settingsRow.smtp_port,
          smtpSecure: Boolean(settingsRow.smtp_secure),
          smtpUser: settingsRow.smtp_user,
          smtpPass: openSecret(settingsRow.smtp_pass, secretOwnerForBusiness(businessId)),
          isActive: Boolean(settingsRow.is_active),
        }
      : null,
  );
  const result = await driver.send(resolvedInput);
  const now = new Date().toISOString();
  if (result.ok) {
    sqlite
      .prepare(
        `UPDATE sent_emails
         SET status = 'sent', message_id = ?, sent_at = ?, error_message = NULL
         WHERE id = ?`,
      )
      .run(result.messageId, now, id);

    recordActivity(businessId, {
      userId,
      action: "emailed",
      entityType: "email",
      entityId: id,
      entityNumber: input.relatedDocumentNumber || input.subject,
      summary: `Emailed "${input.subject}" to ${toCsv}${input.relatedDocumentNumber ? ` (${input.relatedDocumentNumber})` : ""}`,
      details: { subject: input.subject, recipients: toCsv, relatedEntityType: input.relatedEntityType, relatedEntityId: input.relatedEntityId, relatedDocumentNumber: input.relatedDocumentNumber },
      sqlite,
    });

    return { id, messageId: result.messageId, status: "sent" };
  }
  sqlite
    .prepare(
      `UPDATE sent_emails
       SET status = 'failed', error_message = ?, sent_at = ?
       WHERE id = ?`,
    )
    .run(result.error, now, id);
  return { id, messageId: id, status: "failed", errorMessage: result.error };
}

/**
 * List sent emails for a business, newest first. Optionally filter by related
 * entity (e.g. only emails for invoice X). The query is cheap — the audit
 * table is bounded by send volume and indexed on (entity_type, entity_id).
 */
export function listSentEmails(
  businessId: string,
  userId: string,
  filter?: { relatedEntityType?: string; relatedEntityId?: string; /** Only the newest few. */ take?: number },
): SentEmailRow[] {
  const { sqlite } = getBusinessDb(businessId, userId);
  const where: string[] = [];
  const values: string[] = [];
  if (filter?.relatedEntityType) {
    where.push("related_entity_type = ?");
    values.push(filter.relatedEntityType);
  }
  if (filter?.relatedEntityId) {
    where.push("related_entity_id = ?");
    values.push(filter.relatedEntityId);
  }
  const whereClause = where.length ? `WHERE ${where.join(" AND ")}` : "";
  const rows = sqlite
    .prepare(
      `SELECT id, message_id, from_address, to_addresses, cc_addresses, subject,
              body_html, body_text, status, related_entity_type, related_entity_id,
              related_document_number, attachment_filename, attachment_size_bytes,
              sent_at, error_message, created_by, created_at, bcc_addresses
       FROM sent_emails
       ${whereClause}
       ORDER BY created_at DESC
       LIMIT 200`,
    )
    .iterate(...values) as Iterable<SentEmailSqlRow>;
  const readable: SentEmailRow[] = [];
  for (const row of rows) {
    if (canReadEmail(businessId, userId, row)) readable.push(toRow(row));
    if (readable.length === filter?.take) break;
  }
  return readable;
}

/**
 * Fetch a single sent email by id. Returns null if the email doesn't exist
 * or belongs to a different business (the latter is enforced implicitly —
 * the email lives in the business DB, which is keyed by directory_key — so
 * cross-business access is impossible at the connection level).
 */
export function getSentEmail(
  businessId: string,
  userId: string,
  emailId: string,
): SentEmailRow | null {
  const { sqlite } = getBusinessDb(businessId, userId);
  const row = sqlite
    .prepare(
      `SELECT id, message_id, from_address, to_addresses, cc_addresses, subject,
              body_html, body_text, status, related_entity_type, related_entity_id,
              related_document_number, attachment_filename, attachment_size_bytes,
              sent_at, error_message, created_by, created_at, bcc_addresses
       FROM sent_emails
       WHERE id = ?`,
    )
    .get(emailId) as SentEmailSqlRow | undefined;
  return row && canReadEmail(businessId, userId, row) ? toRow(row) : null;
}

/**
 * Helper for forms: parse a comma/semicolon-separated string into a list
 * of `EmailRecipient`. Tolerates bare addresses and `Name <addr>` formats.
 * Empty entries are skipped. Invalid entries are returned with `email=""`
 * so the caller can decide whether to flag them.
 */
export function parseRecipientList(raw: string): EmailRecipient[] {
  if (!raw) return [];
  const out: EmailRecipient[] = [];
  const parts = raw.split(/[,;]\s*/);
  for (const part of parts) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    const match = /^(.*?)\s*<([^>]+)>$/.exec(trimmed);
    if (match) {
      const name = match[1].trim().replace(/^["']|["']$/g, "");
      out.push({ name: name || undefined, email: match[2].trim().toLowerCase() });
    } else {
      out.push({ email: trimmed.toLowerCase() });
    }
  }
  return out;
}

/** The last email this document went out with, and how many there were; null when it never was. One question, on the index. */
export function lastEmailOf(businessId: string, userId: string, type: string, documentId: string): { id: string; at: string; to: string; count: number } | null {
  return (getBusinessDb(businessId, userId).sqlite
    .prepare(`SELECT id, COALESCE(sent_at, created_at) AS at, to_addresses AS "to", COUNT(*) OVER () AS count FROM sent_emails
      WHERE related_entity_type = ? AND related_entity_id = ? AND status IN ('sent', 'delivered') ORDER BY at DESC, rowid DESC LIMIT 1`)
    .get(type.replaceAll("-", "_"), documentId) as { id: string; at: string; to: string; count: number } | undefined) ?? null;
}

/** When this document was last emailed (the send went through), or null. */
export const lastEmailedAt = (businessId: string, userId: string, type: SentEmailRelatedEntityType, documentId: string): string | null =>
  lastEmailOf(businessId, userId, type, documentId)?.at ?? null;
