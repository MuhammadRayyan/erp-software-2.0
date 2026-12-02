"use server";

import { z } from "zod";
import { revalidatePath } from "next/cache";
import { requireApiAuth } from "@/core/auth/api-auth";
import { saveBusinessSignature, saveEmailStyle, savePersonalSignature } from "./email-signature-service";

const signatureSchema = z.string().max(900_000, "The signature is too long. Use fewer or smaller images.");

export type SaveSignatureResult = { ok: true; signatureHtml: string | null } | { ok: false; error: string };

/** Business signature: anyone who can edit settings. */
export async function saveBusinessSignatureAction(businessId: string, html: unknown): Promise<SaveSignatureResult> {
  const req = new Request("http://localhost/api/dummy", { method: "POST" });
  const { session, error } = await requireApiAuth(req, { businessId, module: "settings", action: "edit" });
  if (error || !session) return { ok: false, error: "You don't have permission to change the business signature." };
  const parsed = signatureSchema.safeParse(html);
  if (!parsed.success) return { ok: false, error: parsed.error.issues[0]?.message ?? "Invalid signature." };
  try {
    const signatureHtml = saveBusinessSignature(businessId, session.user.id, parsed.data);
    revalidatePath(`/b/${businessId}/settings/email`);
    return { ok: true, signatureHtml };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : "The signature could not be saved." };
  }
}

/** Personal signature: every member of the business can set their own. */
export async function savePersonalSignatureAction(businessId: string, html: unknown): Promise<SaveSignatureResult> {
  const req = new Request("http://localhost/api/dummy", { method: "POST" });
  const { session, error } = await requireApiAuth(req, { businessId });
  if (error || !session) return { ok: false, error: "Sign in again to change your signature." };
  const parsed = signatureSchema.safeParse(html);
  if (!parsed.success) return { ok: false, error: parsed.error.issues[0]?.message ?? "Invalid signature." };
  try {
    const signatureHtml = savePersonalSignature(businessId, session.user.id, parsed.data);
    revalidatePath(`/b/${businessId}/settings/profile`);
    return { ok: true, signatureHtml };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : "The signature could not be saved." };
  }
}

/** Plain or branded emails: anyone who can edit settings. */
export async function saveEmailStyleAction(
  businessId: string,
  style: unknown,
): Promise<{ ok: true; style: "plain" | "branded" } | { ok: false; error: string }> {
  const req = new Request("http://localhost/api/dummy", { method: "POST" });
  const { session, error } = await requireApiAuth(req, { businessId, module: "settings", action: "edit" });
  if (error || !session) return { ok: false, error: "You don't have permission to change the email style." };
  const parsed = z.enum(["plain", "branded"]).safeParse(style);
  if (!parsed.success) return { ok: false, error: "Choose plain or branded." };
  const saved = saveEmailStyle(businessId, session.user.id, parsed.data);
  revalidatePath(`/b/${businessId}/settings/email`);
  return { ok: true, style: saved };
}
