import { z } from "zod";

export const stockTransferInputSchema = z.object({
  date: z.iso.date("Enter a valid date"),
  itemId: z.string().min(1, "Choose an item"),
  fromLocationId: z.string().min(1, "Choose a location"),
  toLocationId: z.string().min(1, "Choose a location"),
  quantity: z.string().trim().regex(/^\d{1,8}(?:\.\d{1,4})?$/, "Enter a quantity with up to 4 decimals").refine((value) => Number(value) > 0, "Enter a quantity greater than zero"),
}).refine((value) => value.fromLocationId !== value.toLocationId, { path: ["toLocationId"], message: "Choose a different location" });

export type StockTransferInput = z.input<typeof stockTransferInputSchema>;
