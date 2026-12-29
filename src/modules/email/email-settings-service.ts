import { assertMutationPermission } from "@/core/permissions/mutation-permissions";
import { assertAccountFeature } from "@/core/permissions/permissions";
import { getBusinessDb, getBusinessDbForSystem } from "@/core/db/business";
import { recordActivity } from "@/modules/activity-log/activity-log-service";
import { whatChanged } from "@/modules/activity-log/what-changed";
import { createNodemailerTransporter, formatMailbox, getGlobalEmailConfigStatus } from "./email-driver";
import { resolvePublicSmtpHost } from "./smtp-host-guard";
import { describeSmtpError, type SmtpTestStage } from "./smtp-errors";
import { isSealedSecret, openSecret, sealSecret, secretOwnerForBusiness } from "@/core/security/secret-box";
import type {
  BusinessEmailSettings,
  SaveEmailSettingsInput,
  TestEmailInput,
} from "./email-types";

type EmailSettingsRow = {
  id: string;
  sender_name: string | null;
  sender_email: string | null;
  reply_to_email: string | null;
  smtp_host: string | null;
  smtp_port: number | null;
  smtp_secure: number;
  smtp_user: string | null;
  smtp_pass: string | null;
  is_active: number;
  last_tested_at: string | null;
  last_test_status: string | null;
  last_test_error: string | null;
  created_at: string;
  updated_at: string;
};

function mapRow(row: EmailSettingsRow, businessId: string): BusinessEmailSettings {
  const password = openSecret(row.smtp_pass, secretOwnerForBusiness(businessId));
  return {
    id: row.id,
    senderName: row.sender_name,
    senderEmail: row.sender_email,
    replyToEmail: row.reply_to_email,
    smtpHost: row.smtp_host,
    smtpPort: row.smtp_port,
    smtpSecure: Boolean(row.smtp_secure),
    smtpUser: row.smtp_user,
    // Stored encrypted and bound to this business (enc:v2:…). An undecryptable
    // value (secret rotated, sealed for another business) reads as "no password"
    // so the user is asked to re-enter it.
    smtpPass: password,
    hasPassword: Boolean(password),
    isActive: Boolean(row.is_active),
    lastTestedAt: row.last_tested_at,
    lastTestStatus: (row.last_test_status as BusinessEmailSettings["lastTestStatus"]) ?? null,
    lastTestError: row.last_test_error,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

/**
 * Sanitizes email settings before sending to the client browser.
 * Removes the cleartext password and provides `hasPassword: true/false`.
 */
export function sanitizeEmailSettingsForClient(
  settings: BusinessEmailSettings,
): BusinessEmailSettings {
  return {
    ...settings,
    smtpPass: null,
    hasPassword: Boolean(settings.smtpPass || settings.hasPassword),
  };
}

/** Whether an email would leave at all: through the business's own account, or the platform's. */
export function isEmailConnected(businessId: string, userId: string): boolean {
  const own = getBusinessDb(businessId, userId).sqlite
    .prepare("SELECT is_active AND smtp_host IS NOT NULL AND smtp_host <> '' AND smtp_port IS NOT NULL FROM email_settings WHERE id = 'default'").pluck().get();
  return Boolean(own) || getGlobalEmailConfigStatus().driverName !== "disabled";
}

/**
 * Retrieve current email & SMTP settings for a business.
 * Returns default settings object if none has been configured yet.
 */
export function getEmailSettings(businessId: string, userId: string): BusinessEmailSettings {
  return readEmailSettings(getBusinessDb(businessId, userId).sqlite, businessId);
}

/**
 * The same, for mail the platform sends on a business's behalf with no person
 * signed in to it (invites, password resets).
 */
export function getEmailSettingsForSystem(businessId: string): BusinessEmailSettings {
  return readEmailSettings(getBusinessDbForSystem(businessId).sqlite, businessId);
}

function readEmailSettings(sqlite: ReturnType<typeof getBusinessDb>["sqlite"], businessId: string): BusinessEmailSettings {
  const now = new Date().toISOString();

  let row: EmailSettingsRow | undefined;
  try {
    row = sqlite
      .prepare(
        `SELECT id, sender_name, sender_email, reply_to_email, smtp_host, smtp_port,
                smtp_secure, smtp_user, smtp_pass, is_active, last_tested_at,
                last_test_status, last_test_error, created_at, updated_at
         FROM email_settings
         WHERE id = 'default'
         LIMIT 1`,
      )
      .get() as EmailSettingsRow | undefined;
  } catch {
    // If table does not exist
  }

  if (row) {
    // Upgrade a legacy plaintext password to encrypted storage on first read.
    if (row.smtp_pass && !isSealedSecret(row.smtp_pass)) {
      try {
        sqlite
          .prepare("UPDATE email_settings SET smtp_pass = ? WHERE id = 'default'")
          .run(sealSecret(row.smtp_pass, secretOwnerForBusiness(businessId)));
      } catch {
        // Read-only or locked database: retry on the next read.
      }
    }
    return mapRow(row, businessId);
  }

  return {
    id: "default",
    senderName: null,
    senderEmail: null,
    replyToEmail: null,
    smtpHost: null,
    smtpPort: 587,
    smtpSecure: false,
    smtpUser: null,
    smtpPass: null,
    hasPassword: false,
    isActive: false,
    lastTestedAt: null,
    lastTestStatus: null,
    lastTestError: null,
    createdAt: now,
    updatedAt: now,
  };
}

/** Same mail server and sign-in name (host compared case-insensitively). */
function sameMailAccount(a: { host: string | null; user: string | null }, b: { host: string | null; user: string | null }) {
  return (a.host ?? "").trim().toLowerCase() === (b.host ?? "").trim().toLowerCase()
    && (a.user ?? "").trim() === (b.user ?? "").trim();
}

const PASSWORD_AGAIN = "Enter the password again: the mail server or sign-in name changed.";

/**
 * Persist or update email & SMTP settings for a business.
 */
export function saveEmailSettings(
  businessId: string,
  userId: string,
  data: SaveEmailSettingsInput,
): BusinessEmailSettings {
  assertMutationPermission(businessId, userId, "settings", "edit");
  const { sqlite } = getBusinessDb(businessId, userId);
  const existing = getEmailSettings(businessId, userId);
  const now = new Date().toISOString();

  const senderName = data.senderName !== undefined ? data.senderName?.trim() || null : existing.senderName;
  const senderEmail = data.senderEmail !== undefined ? data.senderEmail?.trim()?.toLowerCase() || null : existing.senderEmail;
  const replyToEmail = data.replyToEmail !== undefined ? data.replyToEmail?.trim()?.toLowerCase() || null : existing.replyToEmail;
  const smtpHost = data.smtpHost !== undefined ? data.smtpHost?.trim() || null : existing.smtpHost;
  const smtpPort = data.smtpPort !== undefined ? (data.smtpPort ? Number(data.smtpPort) : null) : existing.smtpPort;
  const smtpSecure = data.smtpSecure !== undefined ? (data.smtpSecure ? 1 : 0) : (existing.smtpSecure ? 1 : 0);
  const smtpUser = data.smtpUser !== undefined ? data.smtpUser?.trim() || null : existing.smtpUser;
  // An empty or missing password keeps the stored one, but only for the same
  // mail server and sign-in name: a stored password is never sent to another
  // server. Whatever is typed is treated as the password itself (never as an
  // already-sealed value).
  const typedPass = data.smtpPass !== undefined && data.smtpPass !== null && data.smtpPass !== "" ? data.smtpPass : null;
  const accountChanged = !sameMailAccount({ host: smtpHost, user: smtpUser }, { host: existing.smtpHost, user: existing.smtpUser });
  if (!typedPass && accountChanged && existing.hasPassword && smtpUser) {
    throw new Error(PASSWORD_AGAIN);
  }
  const smtpPass = typedPass ?? (accountChanged ? null : existing.smtpPass);
  const isActive = data.isActive !== undefined ? (data.isActive ? 1 : 0) : (existing.isActive ? 1 : 0);

  sqlite
    .prepare(
      `INSERT INTO email_settings (
        id, sender_name, sender_email, reply_to_email, smtp_host, smtp_port,
        smtp_secure, smtp_user, smtp_pass, is_active, last_tested_at,
        last_test_status, last_test_error, created_at, updated_at
      ) VALUES ('default', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        sender_name = excluded.sender_name,
        sender_email = excluded.sender_email,
        reply_to_email = excluded.reply_to_email,
        smtp_host = excluded.smtp_host,
        smtp_port = excluded.smtp_port,
        smtp_secure = excluded.smtp_secure,
        smtp_user = excluded.smtp_user,
        smtp_pass = excluded.smtp_pass,
        is_active = excluded.is_active,
        updated_at = excluded.updated_at`,
    )
    .run(
      senderName,
      senderEmail,
      replyToEmail,
      smtpHost,
      smtpPort,
      smtpSecure,
      smtpUser,
      sealSecret(smtpPass, secretOwnerForBusiness(businessId)),
      isActive,
      existing.lastTestedAt,
      existing.lastTestStatus,
      existing.lastTestError,
      existing.createdAt,
      now,
    );
  // Never the password, only whether one was entered.
  recordActivity(businessId, {
    userId, action: "settings_changed", entityType: "email_settings", entityId: "default",
    summary: `Updated email settings: ${whatChanged([
      { label: "Sender name", from: existing.senderName, to: senderName },
      { label: "Sender email", from: existing.senderEmail, to: senderEmail },
      { label: "Replies go to", from: existing.replyToEmail, to: replyToEmail },
      { label: "Mail server", from: existing.smtpHost, to: smtpHost },
      { label: "Port", from: existing.smtpPort, to: smtpPort },
      { label: "Sign-in name", from: existing.smtpUser, to: smtpUser },
      { label: "Password", from: "before", to: typedPass ? "changed" : "before" },
      { label: "Email on", from: Boolean(existing.isActive), to: Boolean(isActive) },
    ], 8) || "nothing changed"}`,
    details: { senderEmail, smtpHost, smtpPort, smtpUser, isActive: Boolean(isActive), passwordChanged: Boolean(typedPass) }, sqlite,
  });

  return getEmailSettings(businessId, userId);
}

/**
 * Store the outcome of a connection test. Only the test fields are written: the
 * connection itself is saved by `saveEmailSettings`, so testing (and then
 * cancelling) a wizard never leaves half-entered settings behind.
 */
function recordTestResult(
  sqlite: ReturnType<typeof getBusinessDb>["sqlite"],
  now: string,
  status: "success" | "failed",
  error: string | null,
) {
  sqlite
    .prepare(
      `INSERT INTO email_settings (id, smtp_secure, is_active, last_tested_at, last_test_status, last_test_error, created_at, updated_at)
       VALUES ('default', 0, 0, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET
         last_tested_at = excluded.last_tested_at,
         last_test_status = excluded.last_test_status,
         last_test_error = excluded.last_test_error,
         updated_at = excluded.updated_at`,
    )
    .run(now, status, error, now, now);
}

/**
 * Verify SMTP connection and send a live test message.
 * Updates last_test_status, last_tested_at, and last_test_error in the database.
 */
export async function verifyAndSendTestEmail(
  businessId: string,
  userId: string,
  input: TestEmailInput,
): Promise<{
  success: boolean;
  message?: string;
  error?: string;
  /** On failure: which check failed (find server, connect, sign in, send). */
  stage?: SmtpTestStage;
  /** On failure: the server's own error text, for "Show details". */
  detail?: string;
  settings?: BusinessEmailSettings;
}> {
  assertMutationPermission(businessId, userId, "settings", "edit");
  // A test message is a business email: refused while emailing documents is off for the account.
  assertAccountFeature(businessId, userId, "email.send_documents");
  const { sqlite } = getBusinessDb(businessId, userId);
  const now = new Date().toISOString();

  const recipient = input.recipient.trim().toLowerCase();
  if (!recipient || !recipient.includes("@")) {
    return { success: false, error: "A valid test recipient email address is required." };
  }

  const existing = getEmailSettings(businessId, userId);
  const host = input.smtpHost?.trim() || existing.smtpHost;
  const port = input.smtpPort ? Number(input.smtpPort) : existing.smtpPort;
  const secure = input.smtpSecure !== undefined ? input.smtpSecure : existing.smtpSecure;
  const user = input.smtpUser?.trim() || existing.smtpUser;
  const typedPass = input.smtpPass && input.smtpPass.trim() ? input.smtpPass : null;
  // The stored password is only ever offered to the server it was saved for.
  if (!typedPass && existing.hasPassword && user && !sameMailAccount({ host, user }, { host: existing.smtpHost, user: existing.smtpUser })) {
    return { success: false, error: PASSWORD_AGAIN };
  }
  const pass = typedPass ?? (sameMailAccount({ host, user }, { host: existing.smtpHost, user: existing.smtpUser }) ? existing.smtpPass : null);
  const senderEmail = input.senderEmail?.trim() || existing.senderEmail || user;
  const senderName = input.senderName?.trim() || existing.senderName || "UAE Manager";

  if (!host) {
    return { success: false, error: "Enter the mail server name." };
  }
  if (!port) {
    return { success: false, error: "Enter the mail server port." };
  }

  // Each check runs in order; on failure `stage` says which one stopped.
  let stage: SmtpTestStage = "server";
  try {
    const target = await resolvePublicSmtpHost(host);
    stage = "connect";
    const transporter = createNodemailerTransporter(
      {
        smtpHost: target.address,
        smtpPort: port,
        smtpSecure: secure,
        smtpUser: user,
        smtpPass: pass,
      },
      { tlsServername: target.servername },
    );
    // verify() opens the connection, negotiates TLS and signs in.
    if (typeof transporter.verify === "function") {
      await transporter.verify();
    }
    stage = "send";

    // 2. Dispatch a verification email
    const fromAddress = formatMailbox({
      name: senderName,
      email: senderEmail || user || "erp@local",
    });

    await transporter.sendMail({
      from: fromAddress,
      to: recipient,
      subject: `[Test] UAE Manager Outbound Delivery Test (${now.slice(0, 10)})`,
      text: `Hello,\n\nThis is a verification test email from your UAE Manager workspace.\n\nConnection Details:\n- SMTP Host: ${host}\n- SMTP Port: ${port}\n- Security: ${secure ? "SSL/TLS (Port 465)" : "STARTTLS (Port 587)"}\n- Authenticated User: ${user || "None"}\n- Timestamp: ${now}\n\nYour outbound email service is functioning properly.\n\nRegards,\nUAE Manager System`,
      html: `
        <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; max-width: 580px; margin: 0 auto; padding: 24px; border: 1px solid #e2e8f0; border-radius: 12px; background: #ffffff;">
          <h2 style="color: #0f172a; margin-top: 0; font-size: 20px;">✓ Outbound Email Delivery Verified</h2>
          <p style="color: #475569; font-size: 14px; line-height: 1.6;">
            This email confirms that your outgoing SMTP server credentials in <strong>UAE Manager</strong> are successfully configured and active.
          </p>
          <div style="background: #f8fafc; border: 1px solid #e2e8f0; border-radius: 8px; padding: 16px; margin: 20px 0; font-size: 13px; color: #334155;">
            <div><strong>SMTP Host:</strong> ${host}</div>
            <div style="margin-top: 6px;"><strong>SMTP Port:</strong> ${port} (${secure ? "SSL/TLS" : "STARTTLS"})</div>
            <div style="margin-top: 6px;"><strong>Sender Identity:</strong> ${fromAddress}</div>
            <div style="margin-top: 6px;"><strong>Recipient:</strong> ${recipient}</div>
            <div style="margin-top: 6px;"><strong>Timestamp:</strong> ${now}</div>
          </div>
          <p style="color: #64748b; font-size: 12px; margin-bottom: 0;">
            Sent automatically via UAE Manager Email Configuration.
          </p>
        </div>
      `,
    });

    recordTestResult(sqlite, now, "success", null);

    return {
      success: true,
      message: `Test message sent to ${recipient}. Check that inbox to confirm it arrived.`,
      settings: sanitizeEmailSettingsForClient(getEmailSettings(businessId, userId)),
    };
  } catch (err) {
    const described = describeSmtpError(err, { host, port, secure, user }, stage);
    const friendlyError = described.message;

    recordTestResult(sqlite, now, "failed", friendlyError);

    return {
      success: false,
      error: friendlyError,
      stage: described.stage,
      detail: described.detail,
      settings: sanitizeEmailSettingsForClient(getEmailSettings(businessId, userId)),
    };
  }
}
