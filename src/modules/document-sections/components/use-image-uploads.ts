"use client";

import * as React from "react";
import { useParams } from "next/navigation";
import { preparePhoto } from "@/lib/image-upload";
import { toast } from "@/lib/toast";
import { uploadFile } from "@/lib/upload-file";
import { IMAGE_LIMITS, documentImagesPath, imageCount, imageNameFromFile, type SectionImage } from "../section-images";
import type { TextSection } from "../sections";

/**
 * The pictures being added to a document's sections. Kept for the whole
 * document and not by each section, so that a section can be moved, renamed
 * or removed meanwhile, the limit counts them all, and the form knows not to
 * save without them.
 */
export function useImageUploads(sections: () => TextSection[], append: (sectionId: string, image: Omit<SectionImage, "size">) => void) {
  const { businessId } = useParams<{ businessId: string }>();
  const [waiting, setWaiting] = React.useState<Record<string, number>>({});
  const total = React.useRef(0);
  const count = (sectionId: string, by: number) => {
    total.current += by;
    setWaiting((now) => ({ ...now, [sectionId]: (now[sectionId] ?? 0) + by }));
  };
  const left = () => Math.max(0, IMAGE_LIMITS.perDocument - imageCount(sections()) - total.current);

  async function add(sectionId: string, files: File[]) {
    const taken = files.slice(0, left());
    if (taken.length < files.length) toast.error(`A document can have up to ${IMAGE_LIMITS.perDocument} images.`);
    count(sectionId, taken.length);
    for (const file of taken) {
      try {
        const photo = await preparePhoto(file);
        if (!photo.ok) throw new Error(photo.error);
        const stored = await uploadFile<{ id: string; width: number; height: number }>(documentImagesPath(businessId).slice(0, -1), photo.file, {
          maxBytes: IMAGE_LIMITS.bytes,
          tooLarge: `${file.name} is too large.`,
          fallbackError: `${file.name} could not be uploaded. Try again.`,
        });
        append(sectionId, { ...stored, name: imageNameFromFile(file.name) });
      } catch (error) {
        toast.error(error instanceof Error ? error.message : "The image could not be uploaded.");
      } finally {
        count(sectionId, -1);
      }
    }
  }

  return { add: (sectionId: string, files: File[]) => void add(sectionId, files), waiting, left, uploading: Object.values(waiting).some((number) => number > 0) };
}
