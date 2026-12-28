import { z } from "zod";
import { matchingLineRichDoc, type RichDoc } from "@/modules/document-sections/rich-text";
import { LINE_DESCRIPTION_MAX } from "./line-limits";

/**
 * A line item's description on every document: a plain text, which everything
 * reads, and beside it the same text with its lists and bold words
 * (`descriptionRich`, stored as JSON in `description_rich`), which the form
 * and the PDF show. The formatted one counts only while it says the same as
 * the plain one, so whatever changes the plain text alone can't leave an old
 * text on the PDF.
 */

/** Spread into a document's line input. */
export const lineDescriptionShape = {
  description: z.string().trim().max(LINE_DESCRIPTION_MAX, `Keep the description under ${LINE_DESCRIPTION_MAX.toLocaleString("en")} characters`),
  /** Checked and cleaned where it is stored (storedFormattedDescription). */
  descriptionRich: z.unknown().optional(),
};

/** What `description_rich` stores for a line: cleaned, and null when it has no formatting or says something else. */
export function storedFormattedDescription(line: { description: string; descriptionRich?: unknown }): string | null {
  const rich = line.descriptionRich ? matchingLineRichDoc(line.descriptionRich, line.description) : null;
  return rich ? JSON.stringify(rich) : null;
}

/** A stored line's formatted description, spread into the form or print data made from it. */
export function formattedDescription(line: { description: string; descriptionRich?: string | null }): { descriptionRich?: RichDoc } {
  const rich = line.descriptionRich ? matchingLineRichDoc(line.descriptionRich, line.description) : null;
  return rich ? { descriptionRich: rich } : {};
}

/** The first line of a description as a name for the line: not blank, and without a list's bullet. */
export const lineTitle = (description: string | null | undefined) =>
  (description ?? "").split(/\r?\n/).map((line) => line.replace(/^\s*[•➢▪–]\s+/, "").replace(/\s+/g, " ").trim()).find(Boolean) ?? "";
