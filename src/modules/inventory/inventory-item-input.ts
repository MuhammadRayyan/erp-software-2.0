import { versionInput } from "@/modules/shared/record-version-input";
import { z } from "zod";
import { quantitySchema } from "@/core/validation/document-schemas";

const optionalMoney = z.union([
  z.literal(""),
  z.string().trim().regex(/^\d{1,10}(?:\.\d{1,2})?$/, "Enter an amount with up to 2 decimals"),
]).optional().default("");

export const inventoryItemInputSchema = z.object({
  version: versionInput,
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
  /** Off: buying it is a cost at once and it is in no stock. Left out: as it is; a new one is tracked when it has opening stock. */
  trackStock: z.boolean().optional(),
  /** Stock an item starts with when it begins to be tracked: posted with it as an "Opening Balance" adjustment. Blank quantity: none. */
  openingQuantity: z.union([z.literal(""), quantitySchema]).optional().default(""),
  openingUnitCost: z.union([z.literal(""), z.string().trim().regex(/^\d{1,10}(?:\.\d{1,2})?$/, "Enter a unit cost with up to 2 decimals")]).optional().default(""),
  /** Blank: the opening balances date while it is open, else today. */
  openingDate: z.union([z.literal(""), z.iso.date("Enter a valid date")]).optional().default(""),
  /** Blank: the default location. */
  openingLocationId: z.string().optional().default(""),
}).superRefine((value, context) => {
  if (!value.openingQuantity) {
    if (value.openingUnitCost) context.addIssue({ code: "custom", path: ["openingQuantity"], message: "Enter a quantity" });
    return;
  }
  if (value.itemType === "S") context.addIssue({ code: "custom", path: ["openingQuantity"], message: "A service has no stock" });
  else if (value.trackStock === false) context.addIssue({ code: "custom", path: ["openingQuantity"], message: "Track stock is off for this item" });
  if (!(Number(value.openingUnitCost) > 0)) context.addIssue({ code: "custom", path: ["openingUnitCost"], message: "Enter a unit cost greater than zero" });
  if (!value.isActive) context.addIssue({ code: "custom", path: ["openingQuantity"], message: "An inactive item can't have opening stock" });
});

export type InventoryItemInput = z.input<typeof inventoryItemInputSchema>;
