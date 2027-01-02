import { z } from "zod";

/**
 * What only the person who saves a posted document can say: one window per
 * save, and a second one only where the first answer leaves something to ask.
 * The save throws it before anything changes; the form shows it and saves
 * again with the answers.
 */
export type EditQuestion = {
  /** The customer has it by email and its total, VAT, customer or date changes. */
  emailed?: { totalText: string; /** Why a credit note can't correct it here. */ noNote?: string } | null;
  /** Another customer or supplier, and these paid nothing but this invoice. */
  move?: { numbers: string[]; to: string } | null;
  /** Its month or VAT return is closed: the first day the books take it. */
  book?: { day: string; why: string; advice?: string } | null;
};
export type EditAnswers = { emailed?: "change" | "credit_note"; move?: boolean; /** The day the window named. */ bookOn?: string };

export class EditQuestionError extends Error {
  constructor(readonly question: EditQuestion) {
    super("This needs an answer first. Save it from its form.");
  }
}
export const editQuestionOf = (error: unknown): EditQuestion | null => (error instanceof EditQuestionError ? error.question : null);

export const editAnswersSchema = z.object({
  emailed: z.enum(["change", "credit_note"]).optional(),
  move: z.boolean().optional(),
  bookOn: z.iso.date().optional(),
});
