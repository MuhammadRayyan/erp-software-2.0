/**
 * Pictures in a section: how large each one is and how they share rows. The
 * form and the PDF both use this, so what is seen while editing is what prints.
 *
 * Pictures follow each other like words: the next one stands beside the last
 * when both fit at their size, else it starts a row. Nothing is cropped.
 */
export const IMAGE_SIZES = ["large", "medium", "small"] as const;
export type ImageSize = (typeof IMAGE_SIZES)[number];
export const IMAGE_SIZE_DEFAULT: ImageSize = "medium";

/**
 * `id`: the stored file (document_images); width and height are its pixels.
 * The rest belongs to this document. `newRow`: it stands under the pictures
 * before it, also where it would fit beside them.
 */
export type SectionImage = { id: string; name: string; size: ImageSize; newRow?: boolean; width: number; height: number };

/** `bytes`: of a stored file; the browser makes pictures smaller than this first (lib/image-upload.ts preparePhoto). */
export const IMAGE_LIMITS = { perDocument: 24, name: 200, bytes: 2 * 1024 * 1024 } as const;

/** An A4 page with ordinary margins (mm); on a narrower one everything shrinks alike. */
export const IMAGE_PAGE_MM = 180;
export const IMAGE_GAP_MM = 4;
/** A picture is as wide as its size (mm): the page, half of it, a third. A tall one is narrower, so that it doesn't tower over the others. */
const LIMITS: Record<ImageSize, { width: number; height: number }> = {
  large: { width: IMAGE_PAGE_MM, height: 160 },
  medium: { width: (IMAGE_PAGE_MM - IMAGE_GAP_MM) / 2, height: 100 },
  small: { width: (IMAGE_PAGE_MM - 2 * IMAGE_GAP_MM) / 3, height: 60 },
};
/** A narrow picture (a phone's screenshot) still gets this much width, for its name. */
const NARROWEST_MM = 35;

export type ImageRow<T> = {
  /** `width`: the picture's place (mm); `fill`: how much of it the picture takes. */
  images: { image: T; index: number; width: number; fill: number }[];
  /** All of them with the gaps between (mm). */
  width: number;
};

/** Puts pictures into rows, in their order. A picture's size never depends on the ones beside it. */
export function imageRows<T extends Pick<SectionImage, "size" | "newRow" | "width" | "height">>(images: readonly T[]): ImageRow<T>[] {
  const rows: ImageRow<T>[] = [];
  images.forEach((image, index) => {
    const limit = LIMITS[image.size];
    const own = Math.min(limit.width, (limit.height * image.width) / image.height);
    const width = Math.max(own, NARROWEST_MM);
    const place = { image, index, width, fill: own / width };
    const row = rows.at(-1);
    if (row && !image.newRow && row.width + IMAGE_GAP_MM + width <= IMAGE_PAGE_MM + 0.01) {
      row.images.push(place);
      row.width += IMAGE_GAP_MM + width;
    } else rows.push({ images: [place], width });
  });
  return rows;
}

/** A new picture is as large as the others in its section when those are alike. */
export const nextImageSize = (images: readonly { size: ImageSize }[]) => (images.length && images.every(({ size }) => size === images[0].size) ? images[0].size : IMAGE_SIZE_DEFAULT);

export const imageCount = (sections: readonly { images?: readonly unknown[] }[]) => sections.reduce((sum, section) => sum + (section.images?.length ?? 0), 0);

/** Where the app serves a business's pictures; the PDF puts the files themselves in their place (document-image-service.ts). */
export const documentImagesPath = (businessId: string) => `/api/businesses/${businessId}/document-images/`;

/** A name for a picture from its file's, or "" for the names cameras, phones, WhatsApp and download sites give. */
export function imageNameFromFile(fileName: string): string {
  const name = fileName.replace(/\.[a-z0-9]{2,5}$/i, "").replace(/[_\s]+/g, " ").trim();
  // A long mix of letters and digits is a code.
  const words = name.replace(/(?=\S*\d)(?=\S*[a-z])[a-z\d]{12,}/gi, " ").replace(/[\d().,:-]+/g, " ").replace(/\b(img|image|dscn?|dscf|pxl|mvimg|vid|photo|picture|pic|screenshot|screen shot|whatsapp|signal|telegram|scan|untitled|download|copy|edited|hdr|wa|at|am|pm|of)\b/gi, "").trim();
  const isCode = /^[0-9a-f-]{16,}$/i.test(name);
  return /\p{L}{2}/u.test(words) && !isCode ? name.replace(/-+/g, (dashes) => (name.includes(" ") ? dashes : " ")).slice(0, IMAGE_LIMITS.name) : "";
}
