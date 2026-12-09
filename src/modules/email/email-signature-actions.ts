"use server";

import { z } from "zod";
import { revalidatePath } from "next/cache";
import { requireApiAuth } from "@/core/auth/api-auth";
import { actionErrorMessage, type ActionResult } from "@/lib/action-result";
import { saveBusinessSignature, saveEmailStyle, savePersonalSignature } from "./email-signature-service";

const signatureSchema = z.string().max(900_000, "The signature is too long. Use fewer or smaller images.");

export type SaveSignatureResult = ActionResult<{ signatureHtml: string | null }>;

/** Business signature: anyone who can edit settings. */
export async function saveBusinessSignatureAction(businessId: string, html: unknown): Promise<SaveSignatureResult> {
  const req = new Request("http://localhost/api/dummy", { method: "POST" });
  const { session, error } = await requireApiAuth(req, { businessId, module: "settings", action: "edit" });
  if (error || !session) return { error: "You don't have permission to change the business signature." };
  const parsed = signatureSchema.safeParse(html);
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Invalid signature." };
  try {
    const signatureHtml = saveBusinessSignature(businessId, session.user.id, parsed.data);
    revalidatePath(`/b/${businessId}/settings/email`);
    return { signatureHtml };
  } catch (err) {
    return { error: actionErrorMessage(err, "The signature could not be saved.") };
  }
}

/** Personal signature: every member of the business can set their own. */
export async function savePersonalSignatureAction(businessId: string, html: unknown): Promise<SaveSignatureResult> {
  const req = new Request("http://localhost/api/dummy", { method: "POST" });
  const { session, error } = await requireApiAuth(req, { businessId });
  if (error || !session) return { error: "Sign in again to change your signature." };
  const parsed = signatureSchema.safeParse(html);
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Invalid signature." };
  try {
    const signatureHtml = savePersonalSignature(businessId, session.user.id, parsed.data);
    revalidatePath(`/b/${businessId}/settings/profile`);
    return { signatureHtml };
  } catch (err) {
    return { error: actionErrorMessage(err, "The signature could not be saved.") };
  }
}

/** Plain or branded emails: anyone who can edit settings. */
export async function saveEmailStyleAction(
  businessId: string,
  style: unknown,
): Promise<ActionResult<{ style: "plain" | "branded" }>> {
  const req = new Request("http://localhost/api/dummy", { method: "POST" });
  const { session, error } = await requireApiAuth(req, { businessId, module: "settings", action: "edit" });
  if (error || !session) return { error: "You don't have permission to change the email style." };
  const parsed = z.enum(["plain", "branded"]).safeParse(style);
  if (!parsed.success) return { error: "Choose plain or branded." };
  const saved = saveEmailStyle(businessId, session.user.id, parsed.data);
  revalidatePath(`/b/${businessId}/settings/email`);
  return { style: saved };
}
