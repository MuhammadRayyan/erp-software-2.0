/**
 * The branded frame every document email is sent in. The user writes only the
 * message (in the compose editor); this wraps it with a header and footer.
 *
 * Shared by the server (sending) and the browser (the compose preview), so it
 * must stay a pure string function with no server imports. It does not clean
 * the message: callers sanitize first (see email-html.ts on the server).
 */

export function escapeEmailText(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/**
 * Plain text (as typed in a template or a note) to simple HTML paragraphs:
 * blank lines start a new paragraph, single line breaks become <br>.
 */
export function textToEmailHtml(text: string): string {
  const paragraphs = text
    .replace(/\r\n/g, "\n")
    .split(/\n{2,}/)
    .map((block) => block.trim())
    .filter(Boolean);
  return paragraphs.map((block) => `<p>${escapeEmailText(block).replace(/\n/g, "<br>")}</p>`).join("");
}

/** "plain" looks like a message written in Gmail or Outlook; "branded" adds a header and frame. */
export type EmailStyle = "plain" | "branded";

export interface EmailLayoutInput {
  businessName: string;
  /** Small caps label above the heading, e.g. "Invoice". */
  documentLabel?: string;
  /** e.g. "INV-0042". */
  documentNumber?: string;
  /** The message body, already sanitized HTML. */
  messageHtml: string;
  /** Name of an attached file, mentioned under the message. */
  attachmentName?: string | null;
}

// Email clients ignore most <style> rules, so spacing is applied inline to the
// elements the editor produces.
function inlineMessageStyles(html: string, style: EmailStyle = "branded"): string {
  // Plain emails use tighter paragraph spacing, like a mail client.
  const paragraph = style === "plain" ? "margin:0 0 10px;" : "margin:0 0 14px;";
  return html
    .replace(/<p>/g, `<p style="${paragraph}">`)
    .replace(/<ul>/g, '<ul style="margin:0 0 14px;padding-left:22px;">')
    .replace(/<ol>/g, '<ol style="margin:0 0 14px;padding-left:22px;">')
    .replace(/<blockquote>/g, '<blockquote style="margin:0 0 14px;padding-left:12px;border-left:3px solid #e2e8f0;color:#475569;">')
    .replace(/<a /g, '<a style="color:#356fd0;" ')
    // Never stretch images: keep the size set in the editor (width attribute), only cap it to the screen.
    .replace(/<img /g, '<img style="max-width:100%;height:auto;border:0;" ');
}

export function renderEmailLayout(input: EmailLayoutInput): string {
  const business = escapeEmailText(input.businessName);
  const label = input.documentLabel ? escapeEmailText(input.documentLabel) : "";
  const number = input.documentNumber ? escapeEmailText(input.documentNumber) : "";
  const header = label || number
    ? `<tr><td style="padding:20px 28px;border-bottom:1px solid #e2e8f0;">
          ${label ? `<p style="margin:0;font-size:11px;letter-spacing:0.08em;text-transform:uppercase;color:#64748b;">${label}</p>` : ""}
          ${number ? `<p style="margin:4px 0 0;font-size:19px;font-weight:600;color:#0f172a;">${number}</p>` : ""}
          <p style="margin:4px 0 0;font-size:13px;color:#64748b;">From ${business}</p>
        </td></tr>`
    : "";
  const attachment = input.attachmentName
    ? `<p style="margin:18px 0 0;padding:10px 12px;border:1px solid #e2e8f0;border-radius:6px;font-size:13px;color:#475569;">📎 ${escapeEmailText(input.attachmentName)} is attached.</p>`
    : "";

  return `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head>
<body style="margin:0;padding:0;background:#f4f6f9;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,'Helvetica Neue',Arial,sans-serif;color:#0f172a;">
  <table role="presentation" cellpadding="0" cellspacing="0" width="100%" style="background:#f4f6f9;padding:24px 12px;">
    <tr><td align="center">
      <table role="presentation" cellpadding="0" cellspacing="0" width="600" style="max-width:600px;width:100%;background:#ffffff;border:1px solid #e2e8f0;border-radius:10px;">
        ${header}
        <tr><td style="padding:24px 28px;font-size:15px;line-height:1.6;color:#1e293b;">
          ${inlineMessageStyles(input.messageHtml, "branded")}
          ${attachment}
        </td></tr>
        <tr><td style="padding:14px 28px;border-top:1px solid #e2e8f0;font-size:12px;color:#94a3b8;">
          Sent by ${business}. Reply to this email to contact us.
        </td></tr>
      </table>
    </td></tr>
  </table>
</body>
</html>`;
}

/**
 * A plain email, as a normal mail client sends it: just the message and
 * signature in a readable font. No frame, header, footer or attachment note
 * (the mail client shows attachments itself).
 */
function renderPlainEmail(messageHtml: string): string {
  return `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head>
<body style="margin:0;padding:12px 16px;">
  <div style="font-family:Arial,Helvetica,sans-serif;font-size:14px;line-height:1.5;color:#222222;">
    ${inlineMessageStyles(messageHtml, "plain")}
  </div>
</body>
</html>`;
}

/** The final email HTML in the business's chosen style. */
export function renderEmail(style: EmailStyle, input: EmailLayoutInput): string {
  return style === "branded" ? renderEmailLayout(input) : renderPlainEmail(input.messageHtml);
}

/** Used when neither a personal nor a business signature exists. */
export function defaultSignatureHtml(businessName: string): string {
  return `<p>Best regards,<br>${escapeEmailText(businessName)}</p>`;
}

const CLOSING = /\n\s*\n\s*(best regards|kind regards|warm regards|regards|best wishes|sincerely|yours sincerely|yours faithfully|many thanks|thanks|cheers),?[ \t]*(\n[^\n]*)?\s*$/i;

/**
 * Templates saved before signatures existed end with their own sign-off
 * ("Best regards,\nAcme LLC"). The signature now follows the message, so that
 * closing is dropped to avoid signing twice.
 */
export function stripTemplateClosing(body: string): string {
  return body.replace(/\r\n/g, "\n").replace(CLOSING, "").trimEnd();
}
