import { versionInput } from "@/modules/shared/record-version-input";
import { z } from "zod";

export const inventoryLocationInputSchema = z.object({
  version: versionInput,
  code: z.string().trim().min(1, "Enter a location code").max(30),
  name: z.string().trim().min(1, "Enter a location name").max(160),
  address: z.string().trim().max(500).optional().default(""),
  isDefault: z.boolean().default(false),
  isActive: z.boolean().default(true),
}).refine((value) => !value.isDefault || value.isActive, { path: ["isDefault"], message: "This location is inactive. Activate it first" });
export type InventoryLocationInput = z.input<typeof inventoryLocationInputSchema>;
