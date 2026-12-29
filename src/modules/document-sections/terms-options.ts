import type { RichDoc } from "./rich-text";
import type { DocumentTermsSection } from "./sections";
import { newSectionId } from "./section-ids";

/** The sales documents a section can start on. A pro forma is an offer: it goes with the quotes. */
export const TERMS_DOCUMENTS = [
  { value: "quotes", label: "Quotes and pro forma invoices", short: "Quotes" },
  { value: "orders", label: "Orders", short: "Orders" },
  { value: "invoices", label: "Invoices", short: "Invoices" },
] as const;
export type TermsDocument = (typeof TERMS_DOCUMENTS)[number]["value"];

/** What a form needs from Settings → Terms & conditions. */
export type TermsSectionOption = { id: string; name: string; defaultBody: RichDoc | null; /** The new documents it is on from the start. */ defaultOn: TermsDocument[] };

/** The sections a new document starts with: those ticked for its kind in Settings. */
export function defaultTermsSections(options: TermsSectionOption[], document: TermsDocument): DocumentTermsSection[] {
  return options.filter((option) => option.defaultOn.includes(document)).map((option) => ({ id: newSectionId(), sourceId: option.id, title: option.name, body: option.defaultBody }));
}
