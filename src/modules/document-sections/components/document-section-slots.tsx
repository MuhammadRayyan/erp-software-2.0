"use client";

import * as React from "react";
import { useWatch, type Control, type FieldValues, type Path, type PathValue, type UseFormSetValue } from "react-hook-form";
import { toast } from "@/lib/toast";
import { SECTION_LIMITS, type ContentSection, type DocumentTermsSection } from "../sections";
import type { TermsSectionOption } from "../terms-options";
import { AddSectionButton, ContentSectionCards, newTableSection, newTextSection } from "./content-sections-editor";
import { TermsSectionsEditor } from "./terms-sections-editor";

/** Sections have no inline error slot, so their errors are said above the form. */
export function sectionErrorMessage(detail: unknown): string {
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

/**
 * The parts every document form places around its line items: custom
 * sections above (with "Add section") and below the lines, and the terms &
 * conditions editor at the end. The values live in the form as
 * `contentSections` and `termsSections`.
 */
export function useDocumentSectionSlots<TFieldValues extends FieldValues>({
  control,
  setValue,
  termsOptions,
}: {
  control: Control<TFieldValues>;
  setValue: UseFormSetValue<TFieldValues>;
  termsOptions: TermsSectionOption[];
}) {
  const contentSections = (useWatch({ control, name: "contentSections" as Path<TFieldValues> }) ?? []) as ContentSection[];
  const termsSections = (useWatch({ control, name: "termsSections" as Path<TFieldValues> }) ?? []) as DocumentTermsSection[];
  const [focusId, setFocusId] = React.useState<string | null>(null);
  const setContentSections = (next: ContentSection[]) =>
    setValue("contentSections" as Path<TFieldValues>, next as PathValue<TFieldValues, Path<TFieldValues>>, { shouldDirty: true });
  const setTermsSections = (next: DocumentTermsSection[]) =>
    setValue("termsSections" as Path<TFieldValues>, next as PathValue<TFieldValues, Path<TFieldValues>>, { shouldDirty: true });

  function addSection(kind: "table" | "text") {
    if (contentSections.length >= SECTION_LIMITS.sections) {
      toast.error(`A document can have up to ${SECTION_LIMITS.sections} sections.`);
      return;
    }
    const section = kind === "table" ? newTableSection("above") : newTextSection("above");
    setFocusId(section.id);
    // New sections land just above the line items.
    const firstBelow = contentSections.findIndex((entry) => entry.placement === "below");
    const next = [...contentSections];
    next.splice(firstBelow < 0 ? next.length : firstBelow, 0, section);
    setContentSections(next);
  }

  return {
    beforeLines: (
      <>
        <ContentSectionCards sections={contentSections} onChange={setContentSections} placement="above" focusId={focusId} />
        <div className="flex">
          <AddSectionButton onAdd={addSection} />
        </div>
      </>
    ),
    afterLines: <ContentSectionCards sections={contentSections} onChange={setContentSections} placement="below" focusId={focusId} />,
    termsEditor: <TermsSectionsEditor options={termsOptions} value={termsSections} onChange={setTermsSections} />,
  };
}
