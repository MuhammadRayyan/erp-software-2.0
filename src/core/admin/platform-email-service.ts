import { eq } from "drizzle-orm";
import { z } from "zod";
import { getSystemDb, getSystemSqlite } from "@/core/db/system";
import { platformSettings, users } from "@/core/db/system-schema";
import { PLATFORM_SECRET_OWNER, sealSecret, openSecret } from "@/core/security/secret-box";
import { recordAuditEvent } from "./audit-service";
import { createNodemailerTransporter } from "@/modules/email/email-driver";
import { formatMailbox } from "@/modules/email/mailbox-utils";
import { PLATFORM_EMAIL_KEY, readStoredPlatformEmail, type StoredPlatformEmail } from "@/modules/email/platform-email-store";
import { describeSmtpError, type SmtpTestStage } from "@/modules/email/smtp-errors";
import { resolvePublicSmtpHost } from "@/modules/email/smtp-host-guard";

function assertPlatformAdmin(userId: string) {
  const user = getSystemDb().select().from(users).where(eq(users.id, userId)).get();
  if (!user?.isSuperAdmin || user.status !== "active") {
    throw new Error("PERMISSION_DENIED: Only a platform admin can change platform email.");
  }
  return user;
}

const platformEmailInputSchema = z.object({
  providerId: z.string().trim().max(40).optional(),
  smtpHost: z.string().trim().min(3, "Enter the mail server.").max(255),
  smtpPort: z.coerce.number().int().min(1, "Enter the port.").max(65535),
  smtpSecure: z.boolean(),
  smtpUser: z.string().trim().max(255).default(""),
  /** Empty keeps the saved password. */
  smtpPass: z.string().max(512).optional(),
  senderName: z.string().trim().min(1, "Enter a sender name.").max(120),
  senderEmail: z.string().trim().toLowerCase().email("Enter a valid sender email."),
  isActive: z.boolean().default(true),
});
export type PlatformEmailInput = z.input<typeof platformEmailInputSchema>;

/** What the settings page shows. Never includes the password. */
export type PlatformEmailView = {
  configured: boolean;
  providerId: string | null;
  smtpHost: string;
  smtpPort: number;
  smtpSecure: boolean;
  smtpUser: string;
  hasPassword: boolean;
  senderName: string;
  senderEmail: string;
  isActive: boolean;
  updatedAt: string | null;
};

export function getPlatformEmailView(): PlatformEmailView {
  const stored = readStoredPlatformEmail();
  if (!stored) {
    return {
      configured: false,
      providerId: null,
      smtpHost: "",
      smtpPort: 587,
      smtpSecure: false,
      smtpUser: "",
      hasPassword: false,
      senderName: "UAE Manager",
      senderEmail: "",
      isActive: false,
      updatedAt: null,
    };
  }
  return {
    configured: true,
    providerId: stored.providerId ?? null,
    smtpHost: stored.smtpHost,
    smtpPort: stored.smtpPort,
    smtpSecure: stored.smtpSecure,
    smtpUser: stored.smtpUser,
    hasPassword: Boolean(stored.smtpPass),
    senderName: stored.senderName,
    senderEmail: stored.senderEmail,
    isActive: stored.isActive,
    updatedAt: stored.updatedAt,
  };
}

/**
 * The typed password, or the saved one. The saved password is only reused for
 * the same server and sign-in name, so changing the host can't send it elsewhere.
 */
function resolvePassword(
  input: { smtpPass?: string; smtpHost: string; smtpPort: number; smtpUser: string },
  existing: StoredPlatformEmail | null,
) {
  if (input.smtpPass) return input.smtpPass;
  if (!existing?.smtpPass) return null;
  const sameServer =
    existing.smtpHost.toLowerCase() === input.smtpHost.toLowerCase() &&
    existing.smtpPort === input.smtpPort &&
    existing.smtpUser.toLowerCase() === input.smtpUser.toLowerCase();
  if (!sameServer) throw new Error("Enter the password again: the mail server or sign-in name changed.");
  return openSecret(existing.smtpPass, PLATFORM_SECRET_OWNER);
}

export function savePlatformEmail(rawInput: PlatformEmailInput, adminUserId: string) {
  const admin = assertPlatformAdmin(adminUserId);
  const input = platformEmailInputSchema.parse(rawInput);
  const existing = readStoredPlatformEmail();
  const password = resolvePassword(input, existing);
  const value: StoredPlatformEmail = {
    providerId: input.providerId,
    smtpHost: input.smtpHost,
    smtpPort: input.smtpPort,
    smtpSecure: input.smtpSecure,
    smtpUser: input.smtpUser,
    smtpPass: password ? sealSecret(password, PLATFORM_SECRET_OWNER) : null,
    senderName: input.senderName,
    senderEmail: input.senderEmail,
    isActive: input.isActive,
  };
  const now = new Date().toISOString();
  const db = getSystemDb();
  getSystemSqlite().transaction(() => {
    db.insert(platformSettings)
      .values({ key: PLATFORM_EMAIL_KEY, value: JSON.stringify(value), updatedAt: now, updatedByUserId: adminUserId })
      .onConflictDoUpdate({
        target: platformSettings.key,
        set: { value: JSON.stringify(value), updatedAt: now, updatedByUserId: adminUserId },
      })
      .run();
    recordAuditEvent({
      action: "platform.settings_changed",
      actorUserId: adminUserId,
      actorKind: "platform_admin",
      targetType: "platform_setting",
      targetId: PLATFORM_EMAIL_KEY,
      metadata: {
        setting: "Platform email",
        senderEmail: input.senderEmail,
        smtpHost: input.smtpHost,
        smtpPort: input.smtpPort,
        isActive: input.isActive,
        passwordChanged: Boolean(input.smtpPass),
        by: admin.email,
      },
    });
  })();
  return getPlatformEmailView();
}

/**
 * Connect, sign in and send a test message with the given (unsaved) settings.
 * Nothing is stored.
 */
export async function testPlatformEmail(
  rawInput: PlatformEmailInput,
  recipient: string,
  adminUserId: string,
): Promise<{ success: true; message: string } | { success: false; error: string; stage: SmtpTestStage; detail: string }> {
  assertPlatformAdmin(adminUserId);
  const input = platformEmailInputSchema.parse(rawInput);
  const to = z.string().trim().toLowerCase().email("Enter a valid test recipient.").parse(recipient);
  const password = resolvePassword(input, readStoredPlatformEmail());

  let stage: SmtpTestStage = "server";
  try {
    const target = await resolvePublicSmtpHost(input.smtpHost);
    stage = "connect";
    const transporter = createNodemailerTransporter(
      { smtpHost: target.address, smtpPort: input.smtpPort, smtpSecure: input.smtpSecure, smtpUser: input.smtpUser || null, smtpPass: password },
      { tlsServername: target.servername },
    );
    if (typeof transporter.verify === "function") await transporter.verify();
    stage = "send";
    await transporter.sendMail({
      from: formatMailbox({ name: input.senderName, email: input.senderEmail }),
      to,
      subject: "UAE Manager platform email test",
      text: `This is a test from UAE Manager platform admin.\n\nAccount invites and password resets will be sent from ${input.senderEmail}.`,
      html: `<div style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;max-width:520px;margin:0 auto;padding:24px;border:1px solid #e2e8f0;border-radius:12px;background:#fff"><h2 style="margin:0 0 12px;font-size:18px;color:#0f172a">Platform email works</h2><p style="margin:0;font-size:14px;line-height:1.6;color:#475569">Account invites and password resets will be sent from <strong>${input.senderEmail}</strong>.</p></div>`,
    });
    return { success: true, message: `Test email sent to ${to}.` };
  } catch (error) {
    const described = describeSmtpError(
      error,
      { host: input.smtpHost, port: input.smtpPort, secure: input.smtpSecure, user: input.smtpUser },
      stage,
    );
    return { success: false, error: described.message, stage: described.stage, detail: described.detail };
  }
}
