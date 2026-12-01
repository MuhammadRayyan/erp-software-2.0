import "server-only";
import sanitizeHtml from "sanitize-html";
import { randomUUID } from "node:crypto";
import { DATA_IMAGE_PATTERN } from "./email-image-limits";
import type { EmailAttachment } from "./email-types";

export class EmailImageLimitError extends Error {}

function dataUrlBytes(dataUrl: string): number {
  const base64 = dataUrl.slice(dataUrl.indexOf(",") + 1);
  const padding = base64.endsWith("==") ? 2 : base64.endsWith("=") ? 1 : 0;
  return Math.floor((base64.length * 3) / 4) - padding;
}

export interface EmbeddedImageLimits {
  maxImages: number;
  maxBytes: number;
}

/**
 * Cleans HTML written in the compose editor or a signature before it is
 * stored or sent. Only the formatting the editor offers survives; scripts,
 * styles, event handlers and unsafe links are removed.
 */
export function sanitizeEmailHtml(html: string, options: { embeddedImages?: EmbeddedImageLimits } = {}): string {
  const embedded = options.embeddedImages;
  const cleaned = sanitizeHtml(html, {
    allowedTags: ["p", "br", "strong", "b", "em", "i", "u", "s", "a", "ul", "ol", "li", "blockquote", "h2", "h3", "hr", "img", "span"],
    allowedAttributes: {
      a: ["href", "target", "rel"],
      img: ["src", "alt", "width", "height"],
    },
    allowedSchemes: ["http", "https", "mailto", "tel"],
    // Uploaded images arrive as data URLs; they are only kept where the caller allows them.
    allowedSchemesByTag: { img: embedded ? ["https", "http", "data"] : ["https", "http"] },
    allowProtocolRelative: false,
    transformTags: {
      a: (tagName, attribs) => ({
        tagName,
        attribs: { href: attribs.href ?? "", target: "_blank", rel: "noopener noreferrer" },
      }),
    },
    exclusiveFilter: (frame) =>
      // Drop empty links left behind when an unsafe href was removed.
      (frame.tag === "a" && !frame.attribs.href) ||
      // Drop images without a usable source, and embedded data that is not a plain image.
      (frame.tag === "img" && (!frame.attribs.src || (frame.attribs.src.startsWith("data:") && !DATA_IMAGE_PATTERN.test(frame.attribs.src)))),
  }).trim();

  if (embedded) {
    const images = cleaned.match(/src="data:image\/[^"]+"/g) ?? [];
    if (images.length > embedded.maxImages) {
      throw new EmailImageLimitError(`Use at most ${embedded.maxImages} uploaded images.`);
    }
    for (const image of images) {
      if (dataUrlBytes(image.slice(5, -1)) > embedded.maxBytes) {
        throw new EmailImageLimitError(`Each uploaded image must be under ${Math.round(embedded.maxBytes / 1024)} KB.`);
      }
    }
  }
  return cleaned;
}

/**
 * Moves embedded (uploaded) images out of the HTML into inline attachments
 * referenced by cid:, which is how email clients such as Gmail and Outlook
 * show pictures that are part of the message. The images travel inside the
 * email itself; nothing is hosted on a web server.
 */
export function extractInlineImages(html: string): { html: string; attachments: EmailAttachment[] } {
  const attachments: EmailAttachment[] = [];
  const seen = new Map<string, string>();
  const out = html.replace(/src="(data:image\/(png|jpeg|gif|webp);base64,([A-Za-z0-9+/]+=*))"/g, (_match, dataUrl: string, type: string, base64: string) => {
    let cid = seen.get(dataUrl);
    if (!cid) {
      cid = `img-${randomUUID()}@inline`;
      seen.set(dataUrl, cid);
      attachments.push({
        filename: `image-${attachments.length + 1}.${type === "jpeg" ? "jpg" : type}`,
        contentType: `image/${type}`,
        data: Buffer.from(base64, "base64"),
        cid,
      });
    }
    return `src="cid:${cid}"`;
  });
  return { html: out, attachments };
}

/** True when the HTML has no visible text or image. */
export function isEmptyEmailHtml(html: string): boolean {
  if (/<img\s/i.test(html)) return false;
  return emailHtmlToText(html).trim().length === 0;
}

/** Plain-text version of a message, for mail clients that do not show HTML. */
export function emailHtmlToText(html: string): string {
  const withBreaks = html
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|h2|h3|blockquote)>/gi, "\n\n")
    .replace(/<li[^>]*>/gi, "• ")
    .replace(/<\/li>/gi, "\n")
    .replace(/<a [^>]*href="([^"]*)"[^>]*>(.*?)<\/a>/gi, (_, href: string, text: string) =>
      text && text !== href ? `${text} (${href})` : href,
    );
  const text = sanitizeHtml(withBreaks, { allowedTags: [], allowedAttributes: {} });
  return text
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}
