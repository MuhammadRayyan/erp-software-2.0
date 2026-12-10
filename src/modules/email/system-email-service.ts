import { getAppBaseUrl, getAppDomain } from "@/core/config/app-url";
import { getEmailDriver, parseMailboxes, type SmtpTransportConfig } from "./email-driver";
import { getEmailSettingsForSystem } from "./email-settings-service";
import { getPlatformSmtpConfig } from "./platform-email-store";

export interface SendSystemEmailResult {
  success: boolean;
  messageId?: string;
  error?: string;
  actionUrl: string;
}

/**
 * Resolve the best available SMTP configuration:
 * 1. Active business-level custom SMTP
 * 2. Active global environment SMTP (honoring SMTP_FROM if defined)
 * 3. Fallback log driver
 */
function resolveEmailTransport(businessId?: string) {
  let customSettings: SmtpTransportConfig | null = null;
  let senderName = "UAE Manager";
  let senderEmail = `noreply@${getAppDomain().split(":")[0]}`;

  if (process.env.SMTP_FROM) {
    const parsed = parseMailboxes(process.env.SMTP_FROM)[0];
    if (parsed) {
      if (parsed.name) senderName = parsed.name;
      if (parsed.email) senderEmail = parsed.email;
    } else if (process.env.SMTP_FROM.includes("@")) {
      senderEmail = process.env.SMTP_FROM.trim();
    }
  } else if (process.env.SMTP_USER && process.env.SMTP_USER.includes("@")) {
    senderEmail = process.env.SMTP_USER.trim();
  }

  // The platform mailbox (set in Platform admin → Settings) wins over environment variables.
  const platform = getPlatformSmtpConfig();
  if (platform) {
    if (platform.senderName) senderName = platform.senderName;
    if (platform.senderEmail) senderEmail = platform.senderEmail;
    else if (platform.smtpUser?.includes("@")) senderEmail = platform.smtpUser;
  }

  if (businessId) {
    try {
      const settings = getEmailSettingsForSystem(businessId);
      if (settings.isActive && settings.smtpHost && settings.smtpPort) {
        customSettings = settings;
      }
      if (settings.senderName) senderName = settings.senderName;
      if (settings.senderEmail) senderEmail = settings.senderEmail;
    } catch {
      // Business settings table not accessible, fallback to global
    }
  }

  const driver = getEmailDriver(customSettings);
  return { driver, senderName, senderEmail };
}

/**
 * Dispatch an invitation email to a new team member with their setup link.
 */
export async function sendInvitationEmail(options: {
  to: string;
  businessId: string;
  businessName: string;
  inviterName?: string;
  inviteToken: string;
}): Promise<SendSystemEmailResult> {
  const baseUrl = getAppBaseUrl();
  const actionUrl = `${baseUrl}/accept-invite?token=${encodeURIComponent(options.inviteToken)}`;
  const { driver, senderName, senderEmail } = resolveEmailTransport(options.businessId);

  const subject = `You're invited to join ${options.businessName} on UAE Manager`;
  const from = { name: senderName, email: senderEmail };
  const to = [{ email: options.to.trim().toLowerCase() }];

  const inviterText = options.inviterName ? `${options.inviterName} has invited you` : "You have been invited";

  const bodyHtml = `
    <!DOCTYPE html>
    <html>
    <head>
      <meta charset="utf-8">
      <meta name="viewport" content="width=device-width, initial-scale=1.0">
      <title>${subject}</title>
    </head>
    <body style="margin: 0; padding: 0; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; background-color: #f8fafc; color: #1e293b;">
      <table width="100%" cellpadding="0" cellspacing="0" style="background-color: #f8fafc; padding: 32px 16px;">
        <tr>
          <td align="center">
            <table width="100%" cellpadding="0" cellspacing="0" style="max-width: 560px; background-color: #ffffff; border-radius: 12px; border: 1px solid #e2e8f0; overflow: hidden; box-shadow: 0 4px 6px -1px rgba(0, 0, 0, 0.05);">
              <tr>
                <td style="padding: 32px 32px 24px; text-align: left; border-bottom: 1px solid #f1f5f9;">
                  <div style="font-size: 20px; font-weight: 700; color: #0f172a; letter-spacing: -0.02em;">
                    UAE Manager
                  </div>
                </td>
              </tr>
              <tr>
                <td style="padding: 32px;">
                  <h1 style="margin: 0 0 16px; font-size: 22px; font-weight: 600; color: #0f172a; line-height: 1.3;">
                    You've been invited to join ${options.businessName}
                  </h1>
                  <p style="margin: 0 0 20px; font-size: 15px; line-height: 1.6; color: #475569;">
                    ${inviterText} to collaborate on <strong>${options.businessName}</strong> using UAE Manager.
                  </p>
                  <p style="margin: 0 0 28px; font-size: 15px; line-height: 1.6; color: #475569;">
                    Please click the button below to set up your account username and choose your password.
                  </p>
                  <div style="text-align: center; margin: 32px 0;">
                    <a href="${actionUrl}" style="display: inline-block; background-color: #0f172a; color: #ffffff; padding: 14px 28px; font-size: 14px; font-weight: 600; text-decoration: none; border-radius: 8px; box-shadow: 0 2px 4px rgba(0,0,0,0.1);">
                      Accept Invitation & Set Up Account
                    </a>
                  </div>
                  <p style="margin: 28px 0 8px; font-size: 13px; color: #64748b; line-height: 1.5;">
                    If the button doesn't work, copy and paste this link into your browser:
                  </p>
                  <p style="margin: 0; font-size: 12px; color: #3b82f6; word-break: break-all;">
                    <a href="${actionUrl}" style="color: #3b82f6; text-decoration: underline;">${actionUrl}</a>
                  </p>
                  <p style="margin: 24px 0 0; font-size: 12px; color: #94a3b8;">
                    This invitation link will expire in 7 days. If you weren't expecting this invitation, you can safely ignore this email.
                  </p>
                </td>
              </tr>
              <tr>
                <td style="padding: 20px 32px; background-color: #f8fafc; border-top: 1px solid #f1f5f9; text-align: center; font-size: 12px; color: #94a3b8;">
                  UAE Manager · Fast, reliable accounting for growing teams
                </td>
              </tr>
            </table>
          </td>
        </tr>
      </table>
    </body>
    </html>
  `;

  const bodyText = `
You've been invited to join ${options.businessName} on UAE Manager.

${inviterText} to collaborate on ${options.businessName}.

To complete your registration, choose your username and password by visiting the following link:
${actionUrl}

This invitation link will expire in 7 days.
  `.trim();

  try {
    const result = await driver.send({
      from,
      to,
      subject,
      bodyHtml,
      bodyText,
    });

    if (driver.name === "log") {
      console.log("[System Email] Development email driver used; delivery was simulated.");
    }

    return {
      success: result.ok,
      messageId: result.ok ? result.messageId : undefined,
      error: !result.ok ? result.error : undefined,
      actionUrl,
    };
  } catch (err) {
    const error = err instanceof Error ? err.message : String(err);
    console.error("[System Email: Invitation] Failed to send:", error);
    return {
      success: false,
      error,
      actionUrl,
    };
  }
}

/**
 * Dispatch a password reset email to a user who forgot their password.
 */
export async function sendPasswordResetEmail(options: {
  to: string;
  userName?: string;
  resetToken: string;
  businessId?: string;
}): Promise<SendSystemEmailResult> {
  const baseUrl = getAppBaseUrl();
  const actionUrl = `${baseUrl}/reset-password?token=${encodeURIComponent(options.resetToken)}`;
  const { driver, senderName, senderEmail } = resolveEmailTransport(options.businessId);

  const subject = "Reset your password for UAE Manager";
  const from = { name: senderName, email: senderEmail };
  const to = [{ email: options.to.trim().toLowerCase() }];
  const greeting = options.userName ? `Hello ${options.userName},` : "Hello,";

  const bodyHtml = `
    <!DOCTYPE html>
    <html>
    <head>
      <meta charset="utf-8">
      <meta name="viewport" content="width=device-width, initial-scale=1.0">
      <title>${subject}</title>
    </head>
    <body style="margin: 0; padding: 0; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; background-color: #f8fafc; color: #1e293b;">
      <table width="100%" cellpadding="0" cellspacing="0" style="background-color: #f8fafc; padding: 32px 16px;">
        <tr>
          <td align="center">
            <table width="100%" cellpadding="0" cellspacing="0" style="max-width: 560px; background-color: #ffffff; border-radius: 12px; border: 1px solid #e2e8f0; overflow: hidden; box-shadow: 0 4px 6px -1px rgba(0, 0, 0, 0.05);">
              <tr>
                <td style="padding: 32px 32px 24px; text-align: left; border-bottom: 1px solid #f1f5f9;">
                  <div style="font-size: 20px; font-weight: 700; color: #0f172a; letter-spacing: -0.02em;">
                    UAE Manager
                  </div>
                </td>
              </tr>
              <tr>
                <td style="padding: 32px;">
                  <h1 style="margin: 0 0 16px; font-size: 22px; font-weight: 600; color: #0f172a; line-height: 1.3;">
                    Reset your password
                  </h1>
                  <p style="margin: 0 0 16px; font-size: 15px; line-height: 1.6; color: #475569;">
                    ${greeting}
                  </p>
                  <p style="margin: 0 0 28px; font-size: 15px; line-height: 1.6; color: #475569;">
                    A request was made to reset the password for your UAE Manager account (<strong>${options.to}</strong>). Click the button below to choose a new password.
                  </p>
                  <div style="text-align: center; margin: 32px 0;">
                    <a href="${actionUrl}" style="display: inline-block; background-color: #0f172a; color: #ffffff; padding: 14px 28px; font-size: 14px; font-weight: 600; text-decoration: none; border-radius: 8px; box-shadow: 0 2px 4px rgba(0,0,0,0.1);">
                      Reset Password
                    </a>
                  </div>
                  <p style="margin: 28px 0 8px; font-size: 13px; color: #64748b; line-height: 1.5;">
                    If the button doesn't work, copy and paste this link into your browser:
                  </p>
                  <p style="margin: 0; font-size: 12px; color: #3b82f6; word-break: break-all;">
                    <a href="${actionUrl}" style="color: #3b82f6; text-decoration: underline;">${actionUrl}</a>
                  </p>
                  <p style="margin: 24px 0 0; font-size: 12px; color: #94a3b8;">
                    This link will expire in 24 hours. If you did not request this password reset, please ignore this email or notify your system administrator.
                  </p>
                </td>
              </tr>
              <tr>
                <td style="padding: 20px 32px; background-color: #f8fafc; border-top: 1px solid #f1f5f9; text-align: center; font-size: 12px; color: #94a3b8;">
                  UAE Manager · Security Notification
                </td>
              </tr>
            </table>
          </td>
        </tr>
      </table>
    </body>
    </html>
  `;

  const bodyText = `
${greeting}

A request was made to reset the password for your UAE Manager account (${options.to}).

To reset your password, visit the following link:
${actionUrl}

This link is valid for 24 hours. If you did not request a password reset, you can safely ignore this email.
  `.trim();

  try {
    const result = await driver.send({
      from,
      to,
      subject,
      bodyHtml,
      bodyText,
    });

    if (driver.name === "log") {
      console.log("[System Email] Development email driver used; delivery was simulated.");
    }

    return {
      success: result.ok,
      messageId: result.ok ? result.messageId : undefined,
      error: !result.ok ? result.error : undefined,
      actionUrl,
    };
  } catch (err) {
    const error = err instanceof Error ? err.message : String(err);
    console.error("[System Email: Password Reset] Failed to send:", error);
    return {
      success: false,
      error,
      actionUrl,
    };
  }
}

/**
 * Dispatch an access granted notification to an existing registered user.
 */
export async function sendAccessGrantedEmail(options: {
  to: string;
  userName: string;
  businessId: string;
  businessName: string;
  role: string;
}): Promise<SendSystemEmailResult> {
  const baseUrl = getAppBaseUrl();
  const actionUrl = `${baseUrl}/b/${options.businessId}/overview`;
  const { driver, senderName, senderEmail } = resolveEmailTransport(options.businessId);

  const subject = `You've been added to ${options.businessName} on UAE Manager`;
  const from = { name: senderName, email: senderEmail };
  const to = [{ email: options.to.trim().toLowerCase() }];

  const bodyHtml = `
    <!DOCTYPE html>
    <html>
    <head>
      <meta charset="utf-8">
      <title>${subject}</title>
    </head>
    <body style="margin: 0; padding: 0; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; background-color: #f8fafc; color: #1e293b;">
      <table width="100%" cellpadding="0" cellspacing="0" style="background-color: #f8fafc; padding: 32px 16px;">
        <tr>
          <td align="center">
            <table width="100%" cellpadding="0" cellspacing="0" style="max-width: 560px; background-color: #ffffff; border-radius: 12px; border: 1px solid #e2e8f0; overflow: hidden;">
              <tr>
                <td style="padding: 32px;">
                  <h1 style="margin: 0 0 16px; font-size: 22px; font-weight: 600; color: #0f172a;">
                    Access granted to ${options.businessName}
                  </h1>
                  <p style="margin: 0 0 20px; font-size: 15px; line-height: 1.6; color: #475569;">
                    Hello ${options.userName}, your account has been granted access to <strong>${options.businessName}</strong> with the <strong>${options.role}</strong> role.
                  </p>
                  <div style="text-align: center; margin: 32px 0;">
                    <a href="${actionUrl}" style="display: inline-block; background-color: #0f172a; color: #ffffff; padding: 14px 28px; font-size: 14px; font-weight: 600; text-decoration: none; border-radius: 8px;">
                      Open Business Workspace
                    </a>
                  </div>
                </td>
              </tr>
            </table>
          </td>
        </tr>
      </table>
    </body>
    </html>
  `;

  const bodyText = `
Hello ${options.userName},

You have been granted access to ${options.businessName} with role '${options.role}'.

Access your workspace directly at:
${actionUrl}
  `.trim();

  try {
    const result = await driver.send({ from, to, subject, bodyHtml, bodyText });
    return {
      success: result.ok,
      messageId: result.ok ? result.messageId : undefined,
      error: !result.ok ? result.error : undefined,
      actionUrl,
    };
  } catch (err) {
    return { success: false, error: err instanceof Error ? err.message : String(err), actionUrl };
  }
}

export async function sendApprovalRequestedEmail(options: {
  businessId: string;
  businessName: string;
  recipientEmail: string;
  recipientName: string;
  requesterName: string;
  documentLabel: string;
  entityNumber: string;
  amountFormatted: string;
  actionPath: string;
}): Promise<SendSystemEmailResult> {
  const { driver, senderName, senderEmail } = resolveEmailTransport(options.businessId);
  const actionUrl = `${getAppBaseUrl()}${options.actionPath}`;
  const from = { name: senderName, email: senderEmail };
  const to = [{ name: options.recipientName, email: options.recipientEmail }];
  const subject = `[${options.businessName}] Approval required: ${options.documentLabel} ${options.entityNumber}`;

  const bodyHtml = `
    <div style="font-family: sans-serif; color: #0f172a; max-width: 560px; margin: 0 auto; padding: 24px; border: 1px solid #e2e8f0; border-radius: 10px;">
      <h2 style="margin: 0 0 12px; font-size: 18px;">Approval required: ${options.documentLabel} ${options.entityNumber}</h2>
      <p style="margin: 0 0 16px; font-size: 14px; color: #475569;">
        Hello ${options.recipientName}, <strong>${options.requesterName}</strong> submitted <strong>${options.documentLabel} ${options.entityNumber}</strong> (${options.amountFormatted}) in <strong>${options.businessName}</strong> for your review.
      </p>
      <a href="${actionUrl}" style="display: inline-block; background-color: #0f172a; color: #ffffff; padding: 10px 20px; font-size: 14px; font-weight: 600; text-decoration: none; border-radius: 6px;">
        Review in Approval Queue
      </a>
    </div>
  `;
  const bodyText = `Hello ${options.recipientName},\n\n${options.requesterName} submitted ${options.documentLabel} ${options.entityNumber} (${options.amountFormatted}) in ${options.businessName} for approval.\n\nReview at: ${actionUrl}`;

  try {
    const result = await driver.send({ from, to, subject, bodyHtml, bodyText });
    return {
      success: result.ok,
      messageId: result.ok ? result.messageId : undefined,
      error: !result.ok ? result.error : undefined,
      actionUrl,
    };
  } catch (err) {
    return { success: false, error: err instanceof Error ? err.message : String(err), actionUrl };
  }
}

export async function sendApprovalDecisionEmail(options: {
  businessId: string;
  businessName: string;
  recipientEmail: string;
  recipientName: string;
  deciderName: string;
  decision: "approved" | "rejected";
  documentLabel: string;
  entityNumber: string;
  note?: string | null;
  actionPath: string;
}): Promise<SendSystemEmailResult> {
  const { driver, senderName, senderEmail } = resolveEmailTransport(options.businessId);
  const actionUrl = `${getAppBaseUrl()}${options.actionPath}`;
  const from = { name: senderName, email: senderEmail };
  const to = [{ name: options.recipientName, email: options.recipientEmail }];
  const verb = options.decision === "approved" ? "Approved" : "Returned to draft";
  const subject = `[${options.businessName}] ${verb}: ${options.documentLabel} ${options.entityNumber}`;

  const bodyHtml = `
    <div style="font-family: sans-serif; color: #0f172a; max-width: 560px; margin: 0 auto; padding: 24px; border: 1px solid #e2e8f0; border-radius: 10px;">
      <h2 style="margin: 0 0 12px; font-size: 18px;">${verb}: ${options.documentLabel} ${options.entityNumber}</h2>
      <p style="margin: 0 0 16px; font-size: 14px; color: #475569;">
        Hello ${options.recipientName}, <strong>${options.deciderName}</strong> ${options.decision === "approved" ? "approved and finalized" : "rejected and returned to draft"} your <strong>${options.documentLabel} ${options.entityNumber}</strong> in <strong>${options.businessName}</strong>.
      </p>
      ${options.note ? `<p style="margin: 0 0 16px; font-size: 13px; color: #334155; background: #f8fafc; padding: 10px 12px; border-radius: 6px;">Note: ${options.note}</p>` : ""}
      <a href="${actionUrl}" style="display: inline-block; background-color: #0f172a; color: #ffffff; padding: 10px 20px; font-size: 14px; font-weight: 600; text-decoration: none; border-radius: 6px;">
        View Document
      </a>
    </div>
  `;
  const bodyText = `Hello ${options.recipientName},\n\n${options.deciderName} ${options.decision === "approved" ? "approved" : "rejected"} ${options.documentLabel} ${options.entityNumber}.${options.note ? ` Note: ${options.note}` : ""}\n\nOpen: ${actionUrl}`;

  try {
    const result = await driver.send({ from, to, subject, bodyHtml, bodyText });
    return {
      success: result.ok,
      messageId: result.ok ? result.messageId : undefined,
      error: !result.ok ? result.error : undefined,
      actionUrl,
    };
  } catch (err) {
    return { success: false, error: err instanceof Error ? err.message : String(err), actionUrl };
  }
}

function escapeHtml(value: string) {
  return value.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
}

/** Shared frame for platform account emails (welcome / set-password). */
function platformEmailHtml(options: { title: string; paragraphs: string[]; buttonLabel: string; actionUrl: string; footnote: string }) {
  const body = options.paragraphs
    .map((p) => `<p style="margin:0 0 16px;font-size:15px;line-height:1.6;color:#475569">${p}</p>`)
    .join("");
  return `<!DOCTYPE html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"><title>${escapeHtml(options.title)}</title></head>
<body style="margin:0;padding:0;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;background-color:#f8fafc;color:#1e293b">
<table width="100%" cellpadding="0" cellspacing="0" style="background-color:#f8fafc;padding:32px 16px"><tr><td align="center">
<table width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;background-color:#ffffff;border-radius:12px;border:1px solid #e2e8f0;overflow:hidden">
<tr><td style="padding:28px 32px 20px;border-bottom:1px solid #f1f5f9"><div style="font-size:18px;font-weight:700;color:#0f172a">UAE Manager</div></td></tr>
<tr><td style="padding:32px">
<h1 style="margin:0 0 16px;font-size:22px;font-weight:600;color:#0f172a;line-height:1.3">${escapeHtml(options.title)}</h1>
${body}
<div style="text-align:center;margin:28px 0"><a href="${options.actionUrl}" style="display:inline-block;background-color:#0f172a;color:#ffffff;padding:13px 26px;font-size:14px;font-weight:600;text-decoration:none;border-radius:8px">${escapeHtml(options.buttonLabel)}</a></div>
<p style="margin:0 0 6px;font-size:13px;color:#64748b">If the button doesn't work, open this link:</p>
<p style="margin:0;font-size:12px;word-break:break-all"><a href="${options.actionUrl}" style="color:#3b82f6">${options.actionUrl}</a></p>
<p style="margin:24px 0 0;font-size:12px;color:#94a3b8">${escapeHtml(options.footnote)}</p>
</td></tr></table></td></tr></table></body></html>`;
}

/**
 * Welcome a new account owner created by the platform admin. The link lets them
 * choose their own password (no password is ever emailed).
 */
export async function sendAccountWelcomeEmail(options: {
  to: string;
  ownerName: string;
  inviteToken: string;
  /** "admin" = invited to run the platform, not to own an account. */
  kind?: "owner" | "admin";
}): Promise<SendSystemEmailResult> {
  const actionUrl = `${getAppBaseUrl()}/accept-invite?token=${encodeURIComponent(options.inviteToken)}`;
  const { driver, senderName, senderEmail } = resolveEmailTransport();
  const subject = "Your UAE Manager account is ready";
  const name = escapeHtml(options.ownerName);
  const result = await driver.send({
    from: { name: senderName, email: senderEmail },
    to: [{ email: options.to.trim().toLowerCase() }],
    subject,
    bodyHtml: platformEmailHtml({
      title: "Welcome to UAE Manager",
      paragraphs: [
        `Hello ${name},`,
        options.kind === "admin"
          ? `You've been added as a platform admin of UAE Manager (<strong>${escapeHtml(options.to)}</strong>). Set your password to sign in.`
          : `An account has been created for you (<strong>${escapeHtml(options.to)}</strong>). Set your password to sign in, then create your first business and invite your team.`,
      ],
      buttonLabel: "Set your password",
      actionUrl,
      footnote: "This link expires in 7 days. If you weren't expecting this email, you can ignore it.",
    }),
    bodyText: `Hello ${options.ownerName},\n\nAn account has been created for you (${options.to}). Set your password to sign in:\n\n${actionUrl}\n\nThis link expires in 7 days.`,
  });
  return { success: result.ok, messageId: result.ok ? result.messageId : undefined, error: !result.ok ? result.error : undefined, actionUrl };
}
