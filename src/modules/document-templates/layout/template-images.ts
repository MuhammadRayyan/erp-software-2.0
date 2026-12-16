/**
 * Images a template carries (logo, letterhead, signature): upload limits and
 * the shared budget. They are stored as data URLs inside the template, which
 * is saved in one request, so together they stay under the 1 MB save limit.
 */
import { dataUrlBytes, formatKb, prepareImageUpload } from "@/lib/image-upload";
import type { TemplateSettings } from "../template-settings";

export type TemplateImageKey = "letterheadBackgroundUrl" | "logoUrl" | "headerImageUrl" | "footerImageUrl" | "signatureImageUrl" | "secondarySignatureImageUrl";

/** Upload limits per image. */
export const IMAGE_LIMITS: Record<TemplateImageKey, { maxDimension: number; maxBytes: number }> = {
  letterheadBackgroundUrl: { maxDimension: 1754, maxBytes: 300 * 1024 },
  logoUrl: { maxDimension: 800, maxBytes: 120 * 1024 },
  headerImageUrl: { maxDimension: 1600, maxBytes: 120 * 1024 },
  footerImageUrl: { maxDimension: 1600, maxBytes: 120 * 1024 },
  signatureImageUrl: { maxDimension: 600, maxBytes: 60 * 1024 },
  secondarySignatureImageUrl: { maxDimension: 600, maxBytes: 60 * 1024 },
};

/** All uploaded images together. */
export const IMAGE_BUDGET_BYTES = 650 * 1024;

export function totalImageBytes(settings: TemplateSettings): number {
  return (Object.keys(IMAGE_LIMITS) as TemplateImageKey[]).reduce((sum, key) => {
    const value = settings[key];
    return sum + (typeof value === "string" && value.startsWith("data:") ? dataUrlBytes(value) : 0);
  }, 0);
}

/** A picked file as the image for `key`, scaled down, or the reason it cannot be used. */
export async function prepareTemplateImage(key: TemplateImageKey, file: File, settings: TemplateSettings): Promise<{ ok: true; dataUrl: string } | { ok: false; error: string }> {
  const result = await prepareImageUpload(file, IMAGE_LIMITS[key]);
  if (!result.ok) return result;
  const total = totalImageBytes({ ...settings, [key]: result.dataUrl });
  if (total > IMAGE_BUDGET_BYTES) {
    return { ok: false, error: `Images in this template would total ${formatKb(total)}; the limit is ${formatKb(IMAGE_BUDGET_BYTES)}. Remove or replace another image first.` };
  }
  return { ok: true, dataUrl: result.dataUrl };
}
