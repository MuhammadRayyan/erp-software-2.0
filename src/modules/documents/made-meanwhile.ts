import { z } from "zod";

/**
 * A form made from an order, quote or pro forma is filled in with what was left
 * of it when it opened. It sends along what that was worked out from, so that
 * the save can tell what was made or changed since (`engine/job-documents.ts`),
 * and the form offers a way on that keeps what was typed.
 */

/** Documents by id with their size: the net of an invoice or order, the quantity of a delivery. */
export type KnownDocuments = Record<string, number>;
/** Spread into a form's input. */
export const knownDocumentsShape = { known: z.record(z.string(), z.number()).optional() };

/** The answer to a save that was stopped for it. */
export type MadeMeanwhile<Line, PartOf = undefined> = {
  known: KnownDocuments;
  /** The order that was made from the quote meanwhile: the document goes on it. */
  order?: { id: string; number: string; partyId: string };
  /** What is left now, for the form; null when nothing is. */
  fill: { lines: Line[]; documentDiscountType?: "none" | "percentage" | "fixed"; documentDiscountValue?: string; /** Whether these prices include VAT. */ amountsIncludeTax?: boolean } | null;
  partOf?: PartOf;
};
