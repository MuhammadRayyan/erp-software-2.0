declare module "nodemailer" {
  export interface Transporter {
    sendMail(options: {
      from?: string;
      to?: string;
      cc?: string;
      bcc?: string;
      replyTo?: string;
      subject?: string;
      text?: string;
      html?: string;
      attachments?: Array<{ filename: string; content: unknown; contentType?: string }>;
    }): Promise<{ messageId: string; response?: string }>;
    verify?(): Promise<true>;
    close?(): void;
  }
  export function createTransport(options: unknown): Transporter;
  const _default: { createTransport: typeof createTransport };
  export default _default;
}

declare module "nodemailer/lib/smtp-connection" {
  /** The low-level SMTP client; used only to read what the server announces (EHLO). */
  export default class SMTPConnection {
    constructor(options: { host: string; port: number; secure?: boolean; servername?: string; connectionTimeout?: number; greetingTimeout?: number; socketTimeout?: number; tls?: { servername?: string } });
    connect(callback: (error?: Error) => void): void;
    quit(): void;
    close(): void;
    on(event: "error", listener: (error: Error) => void): this;
    /** The SIZE the server announced, 0 when it announced none. */
    _maxAllowedSize: number;
  }
}
