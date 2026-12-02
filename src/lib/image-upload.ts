/**
 * Turns an image the user picked into a small, embedded data URL. Large
 * images are scaled down in the browser first, so logos and signature images
 * stay small enough to store and to send inside an email.
 */

export const UPLOADABLE_IMAGE_TYPES = ["image/png", "image/jpeg", "image/gif", "image/webp"] as const;
export const IMAGE_ACCEPT = UPLOADABLE_IMAGE_TYPES.join(",");

export interface ImageUploadLimits {
  /** Longest side after scaling, in pixels. */
  maxDimension: number;
  /** Largest allowed result, in bytes (of the image itself, not the data URL text). */
  maxBytes: number;
}

export type ImageUploadResult = { ok: true; dataUrl: string; bytes: number } | { ok: false; error: string };

/** Size in bytes of the image inside a base64 data URL. */
export function dataUrlBytes(dataUrl: string): number {
  const base64 = dataUrl.slice(dataUrl.indexOf(",") + 1);
  const padding = base64.endsWith("==") ? 2 : base64.endsWith("=") ? 1 : 0;
  return Math.floor((base64.length * 3) / 4) - padding;
}

export function formatKb(bytes: number): string {
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

function readAsDataUrl(file: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });
}

function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error("unreadable"));
    image.src = src;
  });
}

export async function prepareImageUpload(file: File, limits: ImageUploadLimits): Promise<ImageUploadResult> {
  if (!(UPLOADABLE_IMAGE_TYPES as readonly string[]).includes(file.type)) {
    return { ok: false, error: "Choose a PNG, JPG, GIF or WebP image." };
  }
  if (file.size > 10 * 1024 * 1024) {
    return { ok: false, error: "That image is larger than 10 MB. Choose a smaller one." };
  }
  let original: string;
  let image: HTMLImageElement;
  try {
    original = await readAsDataUrl(file);
    image = await loadImage(original);
  } catch {
    return { ok: false, error: "That image could not be read." };
  }

  const scale = Math.min(1, limits.maxDimension / Math.max(image.naturalWidth, image.naturalHeight));
  // GIFs may be animated: keep them as they are, only check the size.
  if (file.type === "image/gif" || (scale === 1 && file.size <= limits.maxBytes)) {
    return file.size <= limits.maxBytes
      ? { ok: true, dataUrl: original, bytes: file.size }
      : { ok: false, error: `That image is ${formatKb(file.size)}. Use one under ${formatKb(limits.maxBytes)}.` };
  }

  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
  canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
  const context = canvas.getContext("2d");
  if (!context) return { ok: false, error: "That image could not be processed." };
  context.drawImage(image, 0, 0, canvas.width, canvas.height);

  // Keep PNG/WebP (logos often have transparency); photos become JPEG.
  const candidates = file.type === "image/jpeg" ? ["image/jpeg"] : ["image/png", "image/webp"];
  for (const type of candidates) {
    const dataUrl = canvas.toDataURL(type, 0.88);
    const bytes = dataUrlBytes(dataUrl);
    if (dataUrl.startsWith(`data:${type}`) && bytes <= limits.maxBytes) return { ok: true, dataUrl, bytes };
  }
  const jpeg = canvas.toDataURL("image/jpeg", 0.8);
  const jpegBytes = dataUrlBytes(jpeg);
  if (file.type === "image/jpeg" && jpegBytes <= limits.maxBytes) return { ok: true, dataUrl: jpeg, bytes: jpegBytes };
  return { ok: false, error: `That image is too large even after shrinking. Use one under ${formatKb(limits.maxBytes)}.` };
}
