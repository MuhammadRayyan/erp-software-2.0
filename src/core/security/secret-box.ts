import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from "node:crypto";
import { resolveBetterAuthSecret } from "@/core/auth/auth-config";

/**
 * Encryption at rest for stored credentials (e.g. a business's SMTP password).
 *
 * AES-256-GCM with a key derived (HKDF-SHA256) from BETTER_AUTH_SECRET, so no
 * new secret has to be provisioned. Stored forms:
 *
 * - `enc:v2:<base64 iv|tag|data>`: sealed for one owner (e.g. `business:<id>`),
 *   which is bound as GCM additional authenticated data. A value copied into
 *   another business's row does not open there.
 * - `enc:v1:<base64 iv|tag|data>`: older values with no owner binding. Still
 *   read; re-sealed as v2 the next time the credential is saved.
 * - anything else: legacy plaintext, returned as-is until re-saved.
 *
 * `sealSecret` always encrypts what it is given, so text that merely looks
 * sealed (someone pasting another tenant's stored value as their "password")
 * is stored as an opaque string and never decrypted.
 *
 * If BETTER_AUTH_SECRET changes (or a backup is restored on an instance with a
 * different secret), stored values can no longer be decrypted: `openSecret`
 * returns null and the user re-enters the credential.
 */
const PREFIX_V1 = "enc:v1:";
const PREFIX_V2 = "enc:v2:";
const IV_BYTES = 12;
const TAG_BYTES = 16;

let cachedKey: { secret: string; key: Buffer } | null = null;

function encryptionKey() {
  const secret = resolveBetterAuthSecret();
  if (cachedKey?.secret !== secret) {
    const key = Buffer.from(hkdfSync("sha256", secret, "modern-erp", "stored-credentials:v1", 32));
    cachedKey = { secret, key };
  }
  return cachedKey.key;
}

/** The owner a v2 value is bound to, e.g. `secretOwnerForBusiness(id)`. */
export type SecretOwner = string;

export function secretOwnerForBusiness(businessId: string): SecretOwner {
  return `business:${businessId}`;
}

/** The platform's own credentials (platform mailbox). */
export const PLATFORM_SECRET_OWNER: SecretOwner = "platform";

export function isSealedSecret(value: string | null | undefined): boolean {
  return typeof value === "string" && (value.startsWith(PREFIX_V1) || value.startsWith(PREFIX_V2));
}

/** True for values sealed before owner binding (re-seal on next save). */
export function isLegacySealedSecret(value: string | null | undefined): boolean {
  return typeof value === "string" && value.startsWith(PREFIX_V1);
}

/**
 * Encrypts a credential for storage, bound to `owner`. Null/empty stays null.
 * The input is always treated as plaintext — never pass a stored value back in.
 */
export function sealSecret(plaintext: string | null | undefined, owner: SecretOwner): string | null {
  if (plaintext === null || plaintext === undefined || plaintext === "") return null;
  if (!owner) throw new Error("sealSecret needs the owner the secret belongs to.");
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv("aes-256-gcm", encryptionKey(), iv);
  cipher.setAAD(Buffer.from(owner, "utf8"));
  const data = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  return PREFIX_V2 + Buffer.concat([iv, cipher.getAuthTag(), data]).toString("base64");
}

function decrypt(body: string, aad: string | null): string | null {
  try {
    const raw = Buffer.from(body, "base64");
    const iv = raw.subarray(0, IV_BYTES);
    const tag = raw.subarray(IV_BYTES, IV_BYTES + TAG_BYTES);
    const decipher = createDecipheriv("aes-256-gcm", encryptionKey(), iv);
    if (aad !== null) decipher.setAAD(Buffer.from(aad, "utf8"));
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(raw.subarray(IV_BYTES + TAG_BYTES)), decipher.final()]).toString("utf8");
  } catch {
    return null;
  }
}

/**
 * Decrypts a stored credential for `owner`. v2 values sealed for another owner,
 * tampered values and values from another secret return null; v1 values and
 * legacy plaintext pass (they predate owner binding).
 */
export function openSecret(stored: string | null | undefined, owner: SecretOwner): string | null {
  if (stored === null || stored === undefined || stored === "") return null;
  if (stored.startsWith(PREFIX_V2)) return decrypt(stored.slice(PREFIX_V2.length), owner);
  if (stored.startsWith(PREFIX_V1)) return decrypt(stored.slice(PREFIX_V1.length), null);
  return stored;
}
