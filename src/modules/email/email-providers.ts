/**
 * Email providers offered by the setup wizard. Choosing one fills in the
 * server, port and security so most users only type their address and
 * password. Shared by client and server code: keep it free of server imports.
 */

export type EmailProviderId = "google" | "microsoft" | "hostinger" | "zoho" | "ses" | "other";

export interface EmailProvider {
  id: EmailProviderId;
  name: string;
  /** One line under the name on the provider card. */
  tagline: string;
  host: string;
  port: number;
  /** true = SSL/TLS from the start (usually port 465); false = STARTTLS (usually 587). */
  secure: boolean;
  /** The sign-in name is the email address itself (false for Amazon SES). */
  usernameIsEmail: boolean;
  /** What to call the secret on the account step. */
  passwordLabel: string;
  /** Short provider-specific guidance shown on the account step. */
  guidance?: string;
  /** The provider's own page for the next step. */
  guidanceLink?: { href: string; label: string };
  /** Host names that identify this provider when reading saved settings. */
  hostPattern?: RegExp;
  /** The provider's published limit for attachments in one email (bytes), when lower than what its server announces. */
  maxAttachmentBytes?: number;
}

export const EMAIL_PROVIDERS: EmailProvider[] = [
  {
    id: "google",
    name: "Google Workspace / Gmail",
    tagline: "Gmail and Google Workspace accounts",
    host: "smtp.gmail.com",
    port: 587,
    secure: false,
    usernameIsEmail: true,
    passwordLabel: "App password",
    guidance:
      "Google needs an app password, not your normal password. Turn on 2-Step Verification for the account, then make one.",
    guidanceLink: { href: "https://myaccount.google.com/apppasswords", label: "Open Google's app passwords" },
    hostPattern: /(^|\.)gmail\.com$|(^|\.)googlemail\.com$/i,
    maxAttachmentBytes: 25 * 1024 * 1024,
  },
  {
    id: "microsoft",
    name: "Microsoft 365 / Outlook",
    tagline: "Microsoft 365, Outlook.com and Exchange Online",
    host: "smtp.office365.com",
    port: 587,
    secure: false,
    usernameIsEmail: true,
    passwordLabel: "Password",
    guidance:
      "Microsoft 365 only accepts this if “Authenticated SMTP” is turned on for the mailbox. If sign-in fails, ask your Microsoft 365 administrator to enable it. If the account uses multi-factor sign-in, use an app password.",
    hostPattern: /office365\.com$|outlook\.com$|(^|\.)live\.com$/i,
    maxAttachmentBytes: 20 * 1024 * 1024,
  },
  {
    id: "hostinger",
    name: "Hostinger",
    tagline: "Hostinger business email",
    host: "smtp.hostinger.com",
    port: 465,
    secure: true,
    usernameIsEmail: true,
    passwordLabel: "Mailbox password",
    hostPattern: /hostinger\.com$/i,
  },
  {
    id: "zoho",
    name: "Zoho Mail",
    tagline: "Zoho Mail and Zoho Workplace",
    host: "smtp.zoho.com",
    port: 465,
    secure: true,
    usernameIsEmail: true,
    passwordLabel: "Password",
    guidance:
      "If your Zoho account is hosted in another region, change the server under Advanced (for example smtp.zoho.eu or smtp.zoho.in). Use an app-specific password if two-factor sign-in is on.",
    hostPattern: /(^|\.)zoho(mail)?\.[a-z.]+$/i,
  },
  {
    id: "ses",
    name: "Amazon SES",
    tagline: "Amazon Simple Email Service",
    host: "email-smtp.us-east-1.amazonaws.com",
    port: 587,
    secure: false,
    usernameIsEmail: false,
    passwordLabel: "SMTP password",
    guidance:
      "Use the SMTP credentials created in the Amazon SES console (not your AWS sign-in). Set the server to your SES region under Advanced, and make sure the sending address is verified in SES.",
    hostPattern: /amazonaws\.com$/i,
  },
  {
    id: "other",
    name: "Other provider",
    tagline: "Any mail server that supports SMTP",
    host: "",
    port: 587,
    secure: false,
    usernameIsEmail: true,
    passwordLabel: "Password",
    guidance: "Your email provider’s help pages list the outgoing (SMTP) server, port and security type.",
  },
];

export function getEmailProvider(id: EmailProviderId): EmailProvider {
  return EMAIL_PROVIDERS.find((provider) => provider.id === id) ?? EMAIL_PROVIDERS[EMAIL_PROVIDERS.length - 1];
}

/** Best guess at which provider saved settings belong to, from the server name. */
export function detectEmailProvider(host: string | null | undefined): EmailProvider {
  const value = (host ?? "").trim();
  if (value) {
    const match = EMAIL_PROVIDERS.find((provider) => provider.hostPattern?.test(value));
    if (match) return match;
  }
  return getEmailProvider("other");
}

/** "SSL/TLS" or "STARTTLS", the two security modes users see. */
export function securityLabel(secure: boolean): string {
  return secure ? "SSL/TLS" : "STARTTLS";
}
