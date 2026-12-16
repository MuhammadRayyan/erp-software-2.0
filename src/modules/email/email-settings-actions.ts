"use server";

import { z } from "zod";
import { revalidatePath } from "next/cache";
import { requireActionAuth } from "@/core/auth/api-auth";
import { assertBusinessAdministrator } from "@/core/permissions/mutation-permissions";
import { actionErrorMessage } from "@/lib/action-result";
import { ACCOUNT_FEATURE_OFF_MESSAGE } from "@/core/permissions/account-features";
import {
  saveEmailSettings,
  verifyAndSendTestEmail,
  sanitizeEmailSettingsForClient,
} from "./email-settings-service";

const saveEmailSettingsSchema = z.object({
  senderName: z.string().max(100).optional().nullable(),
  senderEmail: z
    .string()
    .trim()
    .email("Enter a valid sender email address.")
    .optional()
    .nullable()
    .or(z.literal("")),
  replyToEmail: z
    .string()
    .trim()
    .email("Enter a valid reply-to email address.")
    .optional()
    .nullable()
    .or(z.literal("")),
  smtpHost: z.string().max(255).optional().nullable(),
  smtpPort: z.coerce.number().int().min(1).max(65535).optional().nullable(),
  // Optional so a partial save (e.g. turning email off) keeps the other values.
  smtpSecure: z.boolean().optional(),
  smtpUser: z.string().max(255).optional().nullable(),
  smtpPass: z.string().optional().nullable(),
  isActive: z.boolean().optional(),
});

const sendTestEmailSchema = z.object({
  recipient: z.string().trim().email("Enter a valid recipient email address."),
  senderName: z.string().max(100).optional().nullable(),
  senderEmail: z.string().trim().optional().nullable().or(z.literal("")),
  smtpHost: z.string().max(255).optional().nullable(),
  smtpPort: z.coerce.number().int().min(1).max(65535).optional().nullable(),
  smtpSecure: z.boolean().default(false),
  smtpUser: z.string().max(255).optional().nullable(),
  smtpPass: z.string().optional().nullable(),
});

export async function saveEmailSettingsAction(businessId: string, input: unknown) {
  const { session, access, error: authError } = await requireActionAuth({
    businessId,
    module: "settings",
  });
  if (authError || !session || !access) {
    return { error: "Unauthorized: Administrator permissions required." };
  }
  try {
    assertBusinessAdministrator(businessId, session.user.id);
  } catch (error) {
    return { error: actionErrorMessage(error, "Unauthorized: Administrator permissions required.") };
  }

  const parsed = saveEmailSettingsSchema.safeParse(input);
  if (!parsed.success) {
    const firstIssue = parsed.error.issues[0]?.message || "Validation failed";
    return { error: firstIssue };
  }

  try {
    const updated = saveEmailSettings(businessId, session.user.id, {
      ...parsed.data,
      // undefined = "not sent, keep the saved value"; "" or null = clear it.
      senderEmail: parsed.data.senderEmail === undefined ? undefined : parsed.data.senderEmail || null,
      replyToEmail: parsed.data.replyToEmail === undefined ? undefined : parsed.data.replyToEmail || null,
      smtpHost: parsed.data.smtpHost === undefined ? undefined : parsed.data.smtpHost || null,
      smtpUser: parsed.data.smtpUser === undefined ? undefined : parsed.data.smtpUser || null,
      smtpPass: parsed.data.smtpPass ?? undefined,
    });

    revalidatePath(`/b/${businessId}/settings/email`);
    return { settings: sanitizeEmailSettingsForClient(updated) };
  } catch (err) {
    return { error: actionErrorMessage(err, "Failed to save email settings.") };
  }
}

export async function sendTestEmailAction(businessId: string, input: unknown) {
  const { session, access, error: authError } = await requireActionAuth({
    businessId,
    module: "settings",
  });
  if (authError || !session || !access) {
    return { error: "Unauthorized: Administrator permissions required." };
  }
  try {
    assertBusinessAdministrator(businessId, session.user.id);
  } catch (error) {
    return { error: actionErrorMessage(error, "Unauthorized: Administrator permissions required.") };
  }

  // Emailing documents switched off for the account: say so (the service refuses too).
  if (!access.features["email.send_documents"]) return { error: ACCOUNT_FEATURE_OFF_MESSAGE };

  const parsed = sendTestEmailSchema.safeParse(input);
  if (!parsed.success) {
    const firstIssue = parsed.error.issues[0]?.message || "Validation failed";
    return { error: firstIssue };
  }

  try {
    const result = await verifyAndSendTestEmail(businessId, session.user.id, {
      ...parsed.data,
      senderEmail: parsed.data.senderEmail || null,
      smtpHost: parsed.data.smtpHost || null,
      smtpUser: parsed.data.smtpUser || null,
      smtpPass: parsed.data.smtpPass ?? undefined,
    });

    revalidatePath(`/b/${businessId}/settings/email`);
    return result.success
      ? { message: result.message || "Test message sent.", settings: result.settings }
      : {
          error: result.error || "The test message could not be sent.",
          stage: result.stage,
          detail: result.detail,
          settings: result.settings,
        };
  } catch (err) {
    return {
      error: "The connection test could not run. Try again in a moment.",
      detail: err instanceof Error ? err.message : String(err),
    };
  }
}
