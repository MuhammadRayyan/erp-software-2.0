import { z } from "zod";

export const unitIdSchema = z.string().trim().min(1, "Choose a unit.");
/** The unit's code on e-invoices (UN/ECE). A unit without one is sent as "one". */
const uneceCodeSchema = z.string().trim().max(10);

export const createUnitInputSchema = z.object({
  code: z.string().trim().min(1, "Unit code is required.").max(32, "Keep the unit code under 32 characters."),
  name: z.string().trim().min(1, "Unit name is required.").max(100, "Keep the unit name under 100 characters."),
  uneceCode: uneceCodeSchema,
});

export const unitUneceInputSchema = z.object({ id: unitIdSchema, uneceCode: uneceCodeSchema });
export const unitActiveInputSchema = z.object({ id: unitIdSchema, isActive: z.boolean() });
