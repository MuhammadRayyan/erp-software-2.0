/**
 * Turns mail-server errors into messages a business user can act on. The raw
 * text is kept separately as `detail` so support can still see it.
 */

/** The four checks the connection test runs, in order. */
export type SmtpTestStage = "server" | "connect" | "sign-in" | "send";

export const SMTP_TEST_STAGES: { stage: SmtpTestStage; label: string }[] = [
  { stage: "server", label: "Find the mail server" },
  { stage: "connect", label: "Connect securely" },
  { stage: "sign-in", label: "Sign in" },
  { stage: "send", label: "Send a test message" },
];

export interface SmtpErrorContext {
  host: string;
  port: number;
  secure: boolean;
  user?: string | null;
}

export interface DescribedSmtpError {
  stage: SmtpTestStage;
  message: string;
  detail: string;
}

const GENERIC_TEST_SEND_FAILURE = "Signed in successfully, but the test message could not be sent.";

type ErrorLike = {
  message?: string;
  code?: string;
  responseCode?: number;
  command?: string;
  response?: string;
};

function readError(error: unknown): ErrorLike {
  if (error && typeof error === "object") return error as ErrorLike;
  return { message: String(error) };
}

/**
 * Classify an error thrown while testing or sending through SMTP.
 * `fallbackStage` is the step that was running when the error was thrown; the
 * error's own code wins when it points somewhere more specific.
 */
export function describeSmtpError(
  error: unknown,
  context: SmtpErrorContext,
  fallbackStage: SmtpTestStage,
): DescribedSmtpError {
  const err = readError(error);
  const raw = [err.message, err.response].filter(Boolean).join(" ").trim() || "Unknown error";
  const text = raw.toLowerCase();
  const code = (err.code ?? "").toUpperCase();
  const responseCode = err.responseCode ?? Number(text.match(/\b([45]\d\d)\b/)?.[1] ?? 0);
  const where = `${context.host} (port ${context.port})`;
  const detail = raw;

  // Microsoft 365 tenants and mailboxes can switch password-based SMTP off.
  if (text.includes("smtpclientauthentication is disabled") || text.includes("5.7.139")) {
    return {
      stage: "sign-in",
      message:
        "Microsoft 365 refused the sign-in because Authenticated SMTP is turned off for this mailbox or organisation. Ask your Microsoft 365 administrator to enable it, then test again.",
      detail,
    };
  }
  // Gmail: account needs an app password.
  if (text.includes("application-specific password") || text.includes("5.7.9")) {
    return {
      stage: "sign-in",
      message: "Google requires an app password for this account. Create one in your Google Account and use it here instead of your normal password.",
      detail,
    };
  }
  if (code === "EAUTH" || responseCode === 535 || responseCode === 534 || text.includes("authentication")) {
    return {
      stage: "sign-in",
      message: `The mail server rejected the sign-in for ${context.user || "this account"}. Check the email address and password (some providers need an app password).`,
      detail,
    };
  }
  if (code === "ENOAUTH" || responseCode === 530) {
    return {
      stage: "sign-in",
      message: "The mail server requires a sign-in. Enter the account’s email address and password.",
      detail,
    };
  }
  if (text.includes("could not be resolved") || code === "EDNS" || text.includes("enotfound")) {
    return {
      stage: "server",
      message: `The mail server “${context.host}” could not be found. Check the server name for typos.`,
      detail,
    };
  }
  if (text.includes("must be a public mail server")) {
    return {
      stage: "server",
      message: "This server address points to a private or local network, which is not allowed. Use your provider’s public mail server.",
      detail,
    };
  }
  // Security mismatch: SSL/TLS chosen for a STARTTLS port, or the reverse.
  if (text.includes("wrong version number") || text.includes("ssl routines") || text.includes("greeting never received")) {
    return {
      stage: "connect",
      message: `The connection to ${where} failed because the security setting doesn’t match the port. Port 465 normally uses SSL/TLS and port 587 uses STARTTLS.`,
      detail,
    };
  }
  if (text.includes("certificate") || text.includes("self signed") || text.includes("altnames")) {
    return {
      stage: "connect",
      message: `The secure certificate of ${context.host} could not be verified. Use the exact server name your provider gives (not an IP address or alias).`,
      detail,
    };
  }
  if (text.includes("econnrefused")) {
    return {
      stage: "connect",
      message: `${where} refused the connection. Check the port number.`,
      detail,
    };
  }
  if (code === "ETIMEDOUT" || text.includes("timeout") || text.includes("timed out")) {
    return {
      stage: "connect",
      message: `${where} did not respond in time. Check the server name and port, and that the security setting matches the port.`,
      detail,
    };
  }
  if (code === "ECONNECTION" || code === "ESOCKET" || text.includes("econnreset")) {
    return {
      stage: "connect",
      message: `Could not connect to ${where}. Check the server name, port and security setting.`,
      detail,
    };
  }
  // Errors after sign-in, while sending the message.
  if (text.includes("5.7.0") && (text.includes("security issue") || text.includes("blocked")) || text.includes("blockedmessage")) {
    return {
      stage: "send",
      message: "The mail provider blocked the message because an attachment looks unsafe to it, usually a program or script inside a zip file, or a password-protected archive. Remove that file and send again.",
      detail,
    };
  }
  if (text.includes("5.3.4") || (responseCode === 552 && text.includes("size"))) {
    return {
      stage: "send",
      message: "The message is larger than the mail server accepts. Remove some attachments and send again.",
      detail,
    };
  }
  if (text.includes("sendasdenied") || text.includes("5.2.252") || text.includes("not owned by user") || responseCode === 553) {
    return {
      stage: "send",
      message: "The server won’t let this account send from the “From” address. Use the same address you sign in with, or give the account permission to send as that address.",
      detail,
    };
  }
  if (code === "EENVELOPE" || responseCode === 550 || responseCode === 554) {
    return {
      stage: "send",
      message: "Signed in successfully, but the server refused to send the message. Check that the sender address is allowed on this account and the recipient address is correct.",
      detail,
    };
  }
  return {
    stage: fallbackStage,
    message:
      fallbackStage === "send"
        ? GENERIC_TEST_SEND_FAILURE
        : `The connection test stopped at “${SMTP_TEST_STAGES.find((s) => s.stage === fallbackStage)?.label}”. Check the settings and try again.`,
    detail,
  };
}

/**
 * Plain reason for a real (non-test) send that failed, from the error text the
 * mail driver stored. Falls back to a general sentence when the error is not
 * one we recognise; the raw text stays on the Sent Emails record.
 */
export function describeSendFailure(errorMessage: string | null | undefined, context: SmtpErrorContext): string {
  if (!errorMessage) return "The mail server didn't accept the message.";
  const described = describeSmtpError({ message: errorMessage }, context, "send");
  return described.message === GENERIC_TEST_SEND_FAILURE ? "The mail server didn't accept the message." : described.message;
}
