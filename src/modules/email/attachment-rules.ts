/**
 * Rules for files attached to a document email (besides the document's PDF).
 * Shared by the compose window and the server: keep it free of server imports.
 * The files are only passed to the mail server; nothing is stored.
 */

const MB = 1024 * 1024;

/** The most files that can be added to one email. */
export const MAX_EXTRA_ATTACHMENTS = 20;

/** Never more than this in one request, whatever the mail server allows. */
export const ATTACHMENT_HARD_CAP_BYTES = 40 * MB;

/** When the mail server announces no limit and the provider is unknown. */
export const DEFAULT_ATTACHMENT_LIMIT_BYTES = 20 * MB;

/** What can be attached in total, and where that limit comes from. */
export type EmailAttachmentLimit = { maxBytes: number; source: "provider" | "server" | "default" };

/**
 * File types Gmail and Microsoft refuse to deliver (programs and scripts),
 * so they are turned away before sending rather than bounced after.
 */
const BLOCKED_EXTENSIONS = new Set([
  "ade", "adp", "apk", "appx", "appxbundle", "bat", "cab", "chm", "cmd", "com", "cpl", "diagcab", "diagcfg", "diagpack",
  "dll", "dmg", "ex", "ex_", "exe", "hta", "img", "ins", "iso", "isp", "jar", "jnlp", "js", "jse", "lib", "lnk", "mde",
  "msc", "msi", "msix", "msixbundle", "msp", "mst", "nsh", "pif", "ps1", "scr", "sct", "shb", "sys", "vb", "vbe", "vbs",
  "vhd", "vxd", "wsc", "wsf", "wsh", "xll",
]);

function blockedExtension(name: string): string | null {
  const base = name.split(/[\\/]/).pop() ?? name;
  const extension = base.toLowerCase().split(".").pop() ?? "";
  return base.includes(".") && BLOCKED_EXTENSIONS.has(extension) ? extension : null;
}

/** Why a file can't be attached, or null when it can. */
export function attachmentRejection(name: string, size: number): string | null {
  const extension = blockedExtension(name);
  if (extension) return `${name}: program and script files (.${extension}) are blocked by email providers.`;
  if (size <= 0) return `${name} is empty.`;
  return null;
}

/** Whether a file is a zip archive (by name), so its contents should be checked. */
export function isZipName(name: string): boolean {
  return /\.zip$/i.test(name);
}

/**
 * The names of the files inside a zip archive (read from its central
 * directory) and whether any is password-protected. Null when the data isn't
 * a zip this can read (e.g. ZIP64); the mail provider then judges it.
 */
export function readZipEntries(bytes: Uint8Array): { names: string[]; encrypted: boolean } | null {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const u16 = (offset: number) => view.getUint16(offset, true);
  const u32 = (offset: number) => view.getUint32(offset, true);
  // The end-of-central-directory record sits in the last 64 KB + 22 bytes.
  let end = -1;
  for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 65_557); i -= 1) {
    if (u32(i) === 0x06054b50) { end = i; break; }
  }
  if (end < 0) return null;
  const count = u16(end + 10);
  let offset = u32(end + 16);
  if (offset === 0xffffffff || count === 0xffff) return null;
  const names: string[] = [];
  let encrypted = false;
  const decoder = new TextDecoder();
  for (let n = 0; n < count; n += 1) {
    if (offset + 46 > bytes.length || u32(offset) !== 0x02014b50) return null;
    if (u16(offset + 8) & 1) encrypted = true;
    const nameLength = u16(offset + 28);
    names.push(decoder.decode(bytes.subarray(offset + 46, offset + 46 + nameLength)));
    offset += 46 + nameLength + u16(offset + 30) + u16(offset + 32);
  }
  return { names, encrypted };
}

/** Why a zip can't be attached (a program inside, or a password), or null. */
export function archiveRejection(name: string, bytes: Uint8Array): string | null {
  const entries = readZipEntries(bytes);
  if (!entries) return null;
  if (entries.encrypted) return `${name} is password-protected; email providers block archives they can't scan.`;
  const program = entries.names.find((entry) => blockedExtension(entry));
  return program ? `${name} contains a program or script (${program.split("/").pop()}), which email providers block.` : null;
}

/** "820 KB", "4.3 MB". */
export function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < MB) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${(bytes / MB).toFixed(bytes < 10 * MB ? 1 : 0)} MB`;
}

/** The file names Sent Emails recorded for an email (one per line). */
export function sentAttachmentNames(value: string | null | undefined): string[] {
  return (value ?? "").split("\n").map((name) => name.trim()).filter(Boolean);
}
