import { z } from "zod";

const currencyCodeInputSchema = z.string().trim().length(3)
  .transform((value) => value.toUpperCase()).default("AED");

const exchangeRateInputSchema = z.object({
  currencyCode: currencyCodeInputSchema,
  exchangeRateToBase: z.string().trim().max(40).optional().default(""),
  exchangeRateDate: z.union([z.literal(""), z.iso.date()]).optional().default(""),
  exchangeRateSource: z.union([z.literal(""), z.enum(["Base", "Manual", "CBUAE", "Typed"])]).optional().default(""),
});

export const exchangeRateInputShape = exchangeRateInputSchema.shape;

