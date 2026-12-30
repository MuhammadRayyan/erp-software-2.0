import type { RichDoc } from "./rich-text";
import type { DocumentTermsSection } from "./sections";
import { newSectionId } from "./section-ids";

/** What a form needs from Settings → Terms & conditions. */
export type TermsSectionOption = { id: string; name: string; defaultBody: RichDoc | null; /** On every new sales document from the start. */ defaultOn: boolean };

/** The sections a new document starts with: those ticked in Settings. One made from another document keeps that one's. */
export function defaultTermsSections(options: TermsSectionOption[]): DocumentTermsSection[] {
  return options.filter((option) => option.defaultOn).map((option) => ({ id: newSectionId(), sourceId: option.id, title: option.name, body: option.defaultBody }));
}
