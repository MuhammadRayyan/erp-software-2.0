import "server-only";
import { assertMutationPermission } from "@/core/permissions/mutation-permissions";
import { recordActivity } from "@/modules/activity-log/activity-log-service";
import { whatChanged } from "@/modules/activity-log/what-changed";
import { getBusinessDb } from "@/core/db/business";
import { getBusinessAccess } from "@/core/permissions/permissions";
import { sanitizeEmailHtml, isEmptyEmailHtml } from "./email-html";
import { EMBEDDED_IMAGE_LIMITS } from "./email-image-limits";
import { escapeEmailText, type EmailStyle } from "./email-layout";

export type SignatureSource = "personal" | "business" | "default";

export interface EmailSignatures {
  /** The business signature as saved, or null when none is set. */
  business: string | null;
  /** This user's personal signature in this business, or null. */
  personal: string | null;
}

// Text plus up to three small embedded images.
const MAX_SIGNATURE_LENGTH = 900_000;

/** Used when neither a personal nor a business signature exists. */
export function defaultSignatureHtml(businessName: string): string {
  return `<p>Best regards,<br>${escapeEmailText(businessName)}</p>`;
}

function readBusinessSignature(businessId: string, userId: string): string | null {
  const { sqlite } = getBusinessDb(businessId, userId);
  const row = sqlite.prepare("SELECT signature_html FROM email_settings WHERE id = 'default'").get() as
    | { signature_html: string | null }
    | undefined;
  return row?.signature_html?.trim() ? row.signature_html : null;
}

function readPersonalSignature(businessId: string, userId: string): string | null {
  const { sqlite } = getBusinessDb(businessId, userId);
  const row = sqlite.prepare("SELECT signature_html FROM user_email_signatures WHERE user_id = ?").get(userId) as
    | { signature_html: string }
    | undefined;
  return row?.signature_html?.trim() ? row.signature_html : null;
}

export function getEmailSignatures(businessId: string, userId: string): EmailSignatures {
  return {
    business: readBusinessSignature(businessId, userId),
    personal: readPersonalSignature(businessId, userId),
  };
}

/** The signature added to a new email: the user's own, else the business's, else a simple sign-off. */
export function resolveEmailSignature(
  businessId: string,
  userId: string,
  businessName: string,
): { html: string; source: SignatureSource } {
  const { business, personal } = getEmailSignatures(businessId, userId);
  if (personal) return { html: personal, source: "personal" };
  if (business) return { html: business, source: "business" };
  return { html: defaultSignatureHtml(businessName), source: "default" };
}

function cleanSignature(html: string): string | null {
  const cleaned = sanitizeEmailHtml(html, { embeddedImages: EMBEDDED_IMAGE_LIMITS });
  if (cleaned.length > MAX_SIGNATURE_LENGTH) {
    throw new Error("The signature is too long. Remove some text or images.");
  }
  return isEmptyEmailHtml(cleaned) ? null : cleaned;
}

/** Saves (or, when empty, clears) the business signature. Needs settings edit access. */
export function saveBusinessSignature(businessId: string, userId: string, html: string): string | null {
  assertMutationPermission(businessId, userId, "settings", "edit");
  const signature = cleanSignature(html);
  const { sqlite } = getBusinessDb(businessId, userId);
  const now = new Date().toISOString();
  sqlite
    .prepare(
      `INSERT INTO email_settings (id, smtp_secure, is_active, signature_html, created_at, updated_at)
       VALUES ('default', 0, 0, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET signature_html = excluded.signature_html, updated_at = excluded.updated_at`,
    )
    .run(signature, now, now);
  recordActivity(businessId, { userId, action: "settings_changed", entityType: "email_settings", entityId: "default", summary: signature ? "Changed the business's email signature" : "Removed the business's email signature", sqlite });
  return signature;
}

/** A personal signature belongs to the user, so any active member may set their own (no settings permission). */
function assertMembership(businessId: string, userId: string): void {
  const access = getBusinessAccess(businessId, userId);
  if (!access) throw new Error("User does not have access to this business.");
  if (access.business.status === "suspended" && !access.isSuperAdmin) throw new Error("BUSINESS_SUSPENDED");
}

/** Saves (or, when empty, removes) the signed-in user's own signature. Any member may do this. */
export function savePersonalSignature(businessId: string, userId: string, html: string): string | null {
  assertMembership(businessId, userId);
  const signature = cleanSignature(html);
  const { sqlite } = getBusinessDb(businessId, userId);
  if (!signature) {
    sqlite.prepare("DELETE FROM user_email_signatures WHERE user_id = ?").run(userId);
    return null;
  }
  sqlite
    .prepare(
      `INSERT INTO user_email_signatures (user_id, signature_html, updated_at) VALUES (?, ?, ?)
       ON CONFLICT(user_id) DO UPDATE SET signature_html = excluded.signature_html, updated_at = excluded.updated_at`,
    )
    .run(userId, signature, new Date().toISOString());
  return signature;
}

/** How emails look: "plain" (default, like a normal mail client) or "branded". */
export function getEmailStyle(businessId: string, userId: string): EmailStyle {
  const { sqlite } = getBusinessDb(businessId, userId);
  try {
    const row = sqlite.prepare("SELECT email_style FROM email_settings WHERE id = 'default'").get() as
      | { email_style: string | null }
      | undefined;
    return row?.email_style === "branded" ? "branded" : "plain";
  } catch {
    return "plain";
  }
}

export function saveEmailStyle(businessId: string, userId: string, style: EmailStyle): EmailStyle {
  assertMutationPermission(businessId, userId, "settings", "edit");
  const { sqlite } = getBusinessDb(businessId, userId);
  const now = new Date().toISOString();
  const before = sqlite.prepare("SELECT email_style FROM email_settings WHERE id = 'default'").pluck().get() as string | undefined;
  sqlite
    .prepare(
      `INSERT INTO email_settings (id, smtp_secure, is_active, email_style, created_at, updated_at)
       VALUES ('default', 0, 0, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET email_style = excluded.email_style, updated_at = excluded.updated_at`,
    )
    .run(style, now, now);
  recordActivity(businessId, { userId, action: "settings_changed", entityType: "email_settings", entityId: "default", summary: `Email design: ${whatChanged([{ label: "Style", from: before, to: style }]) || "nothing changed"}`, sqlite });
  return style;
}
