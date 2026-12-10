import { eq } from "drizzle-orm";
import { getSystemDb } from "@/core/db/system";
import { platformSettings } from "@/core/db/system-schema";
import { PLATFORM_SECRET_OWNER, openSecret } from "@/core/security/secret-box";

/**
 * The platform's own outgoing mailbox (e.g. no-reply@yourdomain.com), used for
 * account invites and password resets sent by the platform, and as the fallback
 * for businesses that have not connected their own email. Stored in the system
 * database; the password is sealed with secret-box.
 */
export const PLATFORM_EMAIL_KEY = "email";

export interface StoredPlatformEmail {
  providerId?: string;
  smtpHost: string;
  smtpPort: number;
  smtpSecure: boolean;
  smtpUser: string;
  /** Sealed (enc:v2:…, or enc:v1:… before owner binding). */
  smtpPass: string | null;
  senderName: string;
  senderEmail: string;
  isActive: boolean;
}

export function readStoredPlatformEmail(): (StoredPlatformEmail & { updatedAt: string }) | null {
  try {
    const row = getSystemDb().select().from(platformSettings).where(eq(platformSettings.key, PLATFORM_EMAIL_KEY)).get();
    if (!row) return null;
    return { ...(JSON.parse(row.value) as StoredPlatformEmail), updatedAt: row.updatedAt };
  } catch {
    return null;
  }
}

/** Transport settings for the platform mailbox, or null when it is not set up and switched on. */
export function getPlatformSmtpConfig() {
  const stored = readStoredPlatformEmail();
  if (!stored || !stored.isActive || !stored.smtpHost || !stored.smtpPort) return null;
  return {
    isActive: true,
    smtpHost: stored.smtpHost,
    smtpPort: stored.smtpPort,
    smtpSecure: stored.smtpSecure,
    smtpUser: stored.smtpUser || null,
    smtpPass: openSecret(stored.smtpPass, PLATFORM_SECRET_OWNER),
    senderName: stored.senderName,
    senderEmail: stored.senderEmail,
  };
}
