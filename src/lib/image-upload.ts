/**
 * Turns an image the user picked into a small, embedded data URL. Large
 * images are scaled down in the browser first, so logos and signature images
 * stay small enough to store and to send inside an email.
 */

const UPLOADABLE_IMAGE_TYPES = ["image/png", "image/jpeg", "image/gif", "image/webp"] as const;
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

/** What a picture for a document is made from. No HEIC here: Safari then hands over iPhone photos as JPEG by itself. */
export const PHOTO_ACCEPT = "image/jpeg,image/png,image/webp";
const PHOTO = { maxFile: 25 * 1024 * 1024, side: 1_600, bytes: 900 * 1024, drawingSide: 2_400, drawingBytes: 1024 * 1024 } as const;

export type PreparedPhoto = { ok: true; file: File; width: number; height: number } | { ok: false; error: string };

/**
 * A picture for the sections of a document, small enough for a PDF with many
 * of them to be emailed: about 220 dots per inch across an A4 page. It is
 * always drawn anew, which also turns a phone's photo the right way up and
 * leaves out where it was taken. A PNG (a drawing, a logo) stays one while it
 * is small, so its lines stay sharp; everything else becomes a JPEG, the one
 * kind of photo the PDF keeps as small as it came.
 */
export async function preparePhoto(file: File): Promise<PreparedPhoto> {
  const name = file.name || "image";
  if (file.size > PHOTO.maxFile) return { ok: false, error: `${name} is larger than 25 MB.` };
  const url = URL.createObjectURL(file);
  try {
    const image = await loadImage(url).catch(() => null);
    if (!image?.naturalWidth) {
      return { ok: false, error: /\.hei[cf]$/i.test(name) || /hei[cf]/i.test(file.type) ? `${name} is in the iPhone format (HEIC), which this browser can't open. Save it as JPG first.` : `${name} could not be read as an image.` };
    }
    const draw = (side: number, type: "image/png" | "image/jpeg", quality?: number) => {
      const scale = Math.min(1, side / Math.max(image.naturalWidth, image.naturalHeight));
      const canvas = document.createElement("canvas");
      canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
      canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
      const context = canvas.getContext("2d");
      if (!context) return Promise.resolve(null);
      // A JPEG has no transparency: what was see-through is paper white, not black.
      if (type === "image/jpeg") {
        context.fillStyle = "#ffffff";
        context.fillRect(0, 0, canvas.width, canvas.height);
      }
      context.imageSmoothingQuality = "high";
      context.drawImage(image, 0, 0, canvas.width, canvas.height);
      return new Promise<{ blob: Blob; width: number; height: number } | null>((resolve) =>
        canvas.toBlob((blob) => resolve(blob && { blob, width: canvas.width, height: canvas.height }), type, quality));
    };
    let result = file.type === "image/png" ? await draw(PHOTO.drawingSide, "image/png") : null;
    if (!result || result.blob.size > PHOTO.drawingBytes) {
      for (const quality of [0.82, 0.7, 0.55]) {
        result = await draw(PHOTO.side, "image/jpeg", quality);
        if (result && result.blob.size <= PHOTO.bytes) break;
      }
    }
    if (!result) return { ok: false, error: `${name} could not be processed.` };
    return { ok: true, file: new File([result.blob], name, { type: result.blob.type }), width: result.width, height: result.height };
  } finally {
    URL.revokeObjectURL(url);
  }
}
