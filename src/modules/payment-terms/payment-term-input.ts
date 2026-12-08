import { z } from "zod";

export const paymentTermIdSchema = z.string().trim().min(1, "Choose a payment term.");

export const paymentTermInputSchema = z.object({
  name: z.string().trim().min(1, "Payment term name is required.").max(100, "Keep the name under 100 characters."),
  days_count: z.number("Enter the number of days.").int("Days must be a whole number.").min(0, "Days cannot be negative.").max(3650, "Days must be 3650 or fewer.").optional(),
  term_type: z.enum(["days_after_invoice", "end_of_month"]).optional(),
  is_default: z.boolean().optional(),
});
export type PaymentTermInput = z.input<typeof paymentTermInputSchema>;
