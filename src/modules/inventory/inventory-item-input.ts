import { z } from "zod";

const optionalMoney = z.union([
  z.literal(""),
  z.string().trim().regex(/^\d{1,10}(?:\.\d{1,2})?$/, "Enter an amount with up to 2 decimals"),
]).optional().default("");

export const inventoryItemInputSchema = z.object({
  sku: z.string().trim().max(60).optional().default(""),
  name: z.string().trim().min(1, "Enter an item name").max(160),
  description: z.string().trim().max(1_000).optional().default(""),
  /** Unit id; a unit code or name is also accepted and resolved by the service. */
  unitId: z.string().trim().min(1, "Choose a unit").max(80),
  /** PINT AE item type: G goods, S services, B both. */
  itemType: z.enum(["G", "S", "B"]).optional().default("G"),
  /** Harmonized System code, digits only (dots and spaces are removed). */
  hsCode: z.string().trim().transform((value) => value.replace(/[\s.]/g, "")).pipe(z.union([z.literal(""), z.string().regex(/^\d{4,12}$/, "Enter a 4 to 12 digit HS code")])).optional().default(""),
  /** Service accounting code (BTAE-17, scheme SAC), required for services on e-invoices. */
  serviceAccountingCode: z.string().trim().max(40, "Use at most 40 characters").optional().default(""),
  salesPrice: optionalMoney,
  purchasePrice: optionalMoney,
  salesAccountId: z.string().min(1, "Choose a sales account"),
  inventoryAssetAccountId: z.string().min(1, "Choose an Inventory Asset account"),
  costOfSalesAccountId: z.string().min(1, "Choose a Cost of Sales account"),
  isActive: z.boolean().default(true),
});

export type InventoryItemInput = z.input<typeof inventoryItemInputSchema>;
