import { z } from "zod";

/** One block of Settings → Defaults: only what is changed is sent. */
const sideDefaultsInputSchema = z.object({
  amountsIncludeTax: z.boolean(),
  taxCodeId: z.string().max(100),
  accountId: z.string().max(100),
  paymentTermId: z.string().max(100),
  /** On a delivery note (sales) or a goods receipt (purchases). */
  notes: z.string().max(16000, "The notes are too long."),
  /** On a stock adjustment. */
  stockNotes: z.string().max(16000, "The notes are too long."),
}).partial();
export type SideDefaultsInput = z.infer<typeof sideDefaultsInputSchema>;

export const defaultsInputSchema = z.object({ sales: sideDefaultsInputSchema, purchases: sideDefaultsInputSchema }).partial();
export type DefaultsSide = keyof z.infer<typeof defaultsInputSchema>;
