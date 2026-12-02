/**
 * Limits for images stored in the app (uploaded, not linked from the web).
 * Shared by the upload controls in the browser and the checks on the server.
 * They keep a signature with its images well under the 1 MB request limit.
 */

/** Uploading an image into a signature (scaled down in the browser first). */
export const SIGNATURE_IMAGE_UPLOAD = { maxDimension: 600, maxBytes: 150 * 1024 } as const;

/** The company logo in the business profile (used on PDFs and in signatures). */
export const LOGO_IMAGE_UPLOAD = { maxDimension: 800, maxBytes: 200 * 1024 } as const;

/** What the server accepts in a signature or an email: a few small embedded images. */
export const EMBEDDED_IMAGE_LIMITS = { maxImages: 3, maxBytes: 200 * 1024 } as const;

export const DATA_IMAGE_PATTERN = /^data:image\/(png|jpeg|gif|webp);base64,[A-Za-z0-9+/]+=*$/;
