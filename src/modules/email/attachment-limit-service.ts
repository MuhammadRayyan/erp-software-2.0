import "server-only";
import SMTPConnection from "nodemailer/lib/smtp-connection";
import { getEmailSettings } from "./email-settings-service";
import { EMAIL_PROVIDERS } from "./email-providers";
import { resolvePublicSmtpHost } from "./smtp-host-guard";
import { ATTACHMENT_HARD_CAP_BYTES, DEFAULT_ATTACHMENT_LIMIT_BYTES, type EmailAttachmentLimit } from "./attachment-rules";

/** Room kept for the message, signature images and headers. */
const MESSAGE_OVERHEAD_BYTES = 512 * 1024;
const PROBE_TTL_MS = 6 * 60 * 60 * 1000;
const FAILED_PROBE_TTL_MS = 10 * 60 * 1000;

const announcedSizes = new Map<string, { size: number | null; at: number }>();

/**
 * The message size the mail server announces when a client connects (the
 * SMTP SIZE extension; Gmail says about 35 MB). Cached per server; null
 * when it announces none or can't be reached.
 */
async function announcedMessageSize(host: string, port: number, secure: boolean): Promise<number | null> {
  const key = `${host.toLowerCase()}:${port}:${secure ? 1 : 0}`;
  const cached = announcedSizes.get(key);
  if (cached && Date.now() - cached.at < (cached.size === null ? FAILED_PROBE_TTL_MS : PROBE_TTL_MS)) return cached.size;
  let size: number | null = null;
  try {
    const target = await resolvePublicSmtpHost(host);
    size = await new Promise<number | null>((resolve) => {
      const connection = new SMTPConnection({
        host: target.address,
        port,
        secure,
        tls: { servername: target.servername },
        connectionTimeout: 5000,
        greetingTimeout: 5000,
        socketTimeout: 5000,
      });
      const timer = setTimeout(() => { connection.close(); resolve(null); }, 8000);
      connection.on("error", () => { clearTimeout(timer); resolve(null); });
      connection.connect((error) => {
        clearTimeout(timer);
        const announced = error ? 0 : connection._maxAllowedSize;
        try { connection.quit(); } catch { /* already closed */ }
        resolve(announced > 0 ? announced : null);
      });
    });
  } catch {
    size = null;
  }
  announcedSizes.set(key, { size, at: Date.now() });
  return size;
}

/**
 * How much can be attached to one email from this business: the lowest of
 * what its mail server announces (less the base64 growth of attachments and
 * room for the message) and the provider's published limit (Gmail 25 MB).
 */
export async function getEmailAttachmentLimit(businessId: string, userId: string): Promise<EmailAttachmentLimit> {
  const settings = getEmailSettings(businessId, userId);
  const business = settings.isActive && settings.smtpHost && settings.smtpPort;
  const host = business ? settings.smtpHost! : process.env.SMTP_HOST || null;
  if (!host) return { maxBytes: DEFAULT_ATTACHMENT_LIMIT_BYTES, source: "default" };
  const port = business ? Number(settings.smtpPort) : Number(process.env.SMTP_PORT || (process.env.SMTP_SECURE === "true" ? 465 : 587));
  const secure = business ? Boolean(settings.smtpSecure) : process.env.SMTP_SECURE === "true";

  const candidates: EmailAttachmentLimit[] = [];
  const provider = EMAIL_PROVIDERS.find((entry) => entry.hostPattern?.test(host));
  if (provider?.maxAttachmentBytes) candidates.push({ maxBytes: provider.maxAttachmentBytes, source: "provider" });
  const announced = await announcedMessageSize(host, port, secure);
  // Attachments travel base64-encoded: 3 bytes of file take 4 bytes of message.
  if (announced) candidates.push({ maxBytes: Math.floor(announced * 0.75) - MESSAGE_OVERHEAD_BYTES, source: "server" });
  if (!candidates.length) return { maxBytes: DEFAULT_ATTACHMENT_LIMIT_BYTES, source: "default" };
  const lowest = candidates.reduce((best, entry) => (entry.maxBytes < best.maxBytes ? entry : best));
  return { maxBytes: Math.max(0, Math.min(lowest.maxBytes, ATTACHMENT_HARD_CAP_BYTES)), source: lowest.source };
}
