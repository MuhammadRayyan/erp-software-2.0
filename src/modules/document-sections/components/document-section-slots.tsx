"use client";

import { ChevronDown } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useOptionalFieldsAsTickBoxes } from "@/components/optional-fields-provider";
import * as React from "react";
import { useWatch, type Control, type FieldValues, type UseFormGetValues, type UseFormSetValue } from "react-hook-form";
import { toast } from "@/lib/toast";
import { nextImageSize } from "../section-images";
import { SECTION_LIMITS, tablesAsFormattedText, type ContentSection, type DocumentTermsSection, type SectionPlacement, type TextSection } from "../sections";
import type { TermsSectionOption } from "../terms-options";
import { AddImagesLink, AddSectionButton, ContentSectionCards, newTextSection } from "./content-sections-editor";
import { useImageUploads } from "./use-image-uploads";
import { TermsSectionsEditor } from "./terms-sections-editor";

/** Sections have no inline error slot, so their errors are said above the form. */
function sectionErrorMessage(detail: unknown): string {
  const text = Array.isArray(detail) ? String(detail[0] ?? "") : typeof detail === "string" ? detail : "";
  return `A section or terms section can't be saved${text ? `: ${text}` : "."}`;
}

function firstMessage(value: unknown): string | undefined {
  if (!value || typeof value !== "object") return undefined;
  if ("message" in value && typeof (value as { message: unknown }).message === "string") return (value as { message: string }).message;
  for (const child of Object.values(value)) {
    const message = firstMessage(child);
    if (message) return message;
  }
  return undefined;
}

/** A section error from server field errors (paths like "termsSections.0.title"), or null. */
export function sectionServerError(fieldErrors: Record<string, string[]> | undefined): string | null {
  const entry = Object.entries(fieldErrors ?? {}).find(([path]) => /^(contentSections|termsSections)/.test(path));
  return entry ? sectionErrorMessage(entry[1]) : null;
}

/** A section error from the form's client-side validation errors, or null. */
export function sectionFormError(formErrors: Record<string, unknown>): string | null {
  const error = formErrors.contentSections ?? formErrors.termsSections;
  return error ? sectionErrorMessage(firstMessage(error)) : null;
}

type Images = Omit<ReturnType<typeof useImageUploads>, "uploading">;

/**
 * The sections on one side of the line items, and the link that adds one.
 * They watch their own part of the form: a letter typed in a section doesn't
 * draw the lines again, nor one typed in a line the sections.
 */
function PlacedSections({ control, placement, focusId, read, onChange, onAdd, images }: {
  control: Control<FieldValues>;
  placement: SectionPlacement;
  focusId: string | null;
  read: () => TextSection[];
  onChange: (next: TextSection[]) => void;
  onAdd: (placement: SectionPlacement, files?: File[]) => void;
  images: Images;
}) {
  const stored = useWatch({ control, name: "contentSections" }) as ContentSection[] | undefined;
  // A table is part of a text: table sections from before that open as one, and are stored so once something in the sections changes.
  const sections = React.useMemo(() => tablesAsFormattedText(stored ?? []), [stored]);
  return (
    <>
      <ContentSectionCards sections={sections} read={read} onChange={onChange} placement={placement} focusId={focusId} images={images} />
      <div className="flex">
        {placement === "above" ? <AddSectionButton onAdd={() => onAdd("above")} /> : <AddImagesLink onFiles={(files) => onAdd("below", files)} />}
      </div>
    </>
  );
}

/** What stands behind "More": shown once it is open, or when the document has any of it. */
function Written({ control, open, otherwise = null, children }: { control: Control<FieldValues>; open: boolean; otherwise?: React.ReactNode; children: React.ReactNode }) {
  const sections = useWatch({ control, name: "contentSections", disabled: open }) as ContentSection[] | undefined;
  const terms = useWatch({ control, name: "termsSections", disabled: open }) as DocumentTermsSection[] | undefined;
  return open || sections?.length || terms?.length ? children : otherwise;
}

function PlacedTerms({ control, options, onChange }: { control: Control<FieldValues>; options: TermsSectionOption[]; onChange: (next: DocumentTermsSection[]) => void }) {
  const value = (useWatch({ control, name: "termsSections" }) ?? []) as DocumentTermsSection[];
  return <TermsSectionsEditor options={options} value={value} onChange={onChange} />;
}

/**
 * The parts every document form places around its line items: custom
 * sections above (with "Add section") and below the lines, and the terms &
 * conditions editor at the end. The values live in the form as
 * `contentSections` and `termsSections`.
 */
export function useDocumentSectionSlots<TFieldValues extends FieldValues>(form: {
  control: Control<TFieldValues>;
  setValue: UseFormSetValue<TFieldValues>;
  getValues: UseFormGetValues<TFieldValues>;
  termsOptions: TermsSectionOption[];
  /** On papers we only record: sections, pictures and terms show after "More", or when there are any. */
  behindMore?: boolean;
}) {
  // The two lists are the same in every document's form.
  const { control, setValue, getValues } = form as unknown as { control: Control<FieldValues>; setValue: UseFormSetValue<FieldValues>; getValues: UseFormGetValues<FieldValues> };
  const asTickBoxes = useOptionalFieldsAsTickBoxes();
  const [more, setMore] = React.useState(false);
  const open = more || !form.behindMore || !asTickBoxes;
  const [focusId, setFocusId] = React.useState<string | null>(null);
  /** The sections with every change so far, also one that is not drawn yet (a picture just added, a letter typed). */
  const read = () => tablesAsFormattedText((getValues("contentSections") ?? []) as ContentSection[]);
  const write = (next: TextSection[]) => setValue("contentSections", next, { shouldDirty: true });
  const { uploading, ...images } = useImageUploads(read, (sectionId, image) =>
    write(read().map((section) => (section.id === sectionId ? { ...section, images: [...(section.images ?? []), { ...image, size: nextImageSize(section.images ?? []) }] } : section))));

  function addSection(placement: SectionPlacement, files?: File[]) {
    const sections = read();
    if (sections.length >= SECTION_LIMITS.sections) {
      toast.error(`A document can have up to ${SECTION_LIMITS.sections} sections.`);
      return;
    }
    if (files && !images.left()) return images.add("", files);
    const section = newTextSection(placement);
    if (!files) setFocusId(section.id);
    // New sections land beside the button that adds them: just above the line items, or last below them.
    const firstBelow = sections.findIndex((entry) => entry.placement === "below");
    sections.splice(placement === "below" || firstBelow < 0 ? sections.length : firstBelow, 0, section);
    write(sections);
    if (files) images.add(section.id, files);
  }
  const placed = { control, focusId, read, onChange: write, onAdd: addSection, images };

  return {
    /** Why the document can't be saved just now, or null: pictures still on their way in would be left out. */
    busy: uploading ? "Images are still being added. Save again when they are in." : null,
    beforeLines: <Written control={control} open={open} otherwise={<Button type="button" variant="ghost" size="sm" className="self-start" onClick={() => setMore(true)}><ChevronDown className="size-4" /> More</Button>}><PlacedSections {...placed} placement="above" /></Written>,
    afterLines: <Written control={control} open={open}><PlacedSections {...placed} placement="below" /></Written>,
    termsEditor: <Written control={control} open={open}><PlacedTerms control={control} options={form.termsOptions} onChange={(next) => setValue("termsSections", next, { shouldDirty: true })} /></Written>,
  };
}
