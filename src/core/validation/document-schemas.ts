import { z } from "zod";

/**
 * Shared Zod building blocks for commercial document input schemas.
 * Keep these canonical: document modules must import from here instead of
 * redefining identical quantity/money/flag/project schemas locally.
 */

export const quantitySchema = z
  .string()
  .trim()
  .regex(/^\d{1,8}(?:\.\d{1,4})?$/, "Enter a quantity with up to 4 decimals")
  .refine((value) => Number(value) > 0, "Quantity must be greater than zero");

/**
 * Money as typed. The decimals a currency allows (0 for JPY, 2 for AED, 3 for
 * BHD/KWD/OMR) are checked by the service once the document's currency is
 * known (`parseCurrencyAmountToMinor`); the schema accepts up to 4 decimals
 * (the largest ISO 4217 minor unit).
 */
export const moneySchema = z
  .string()
  .trim()
  .regex(/^\d{1,10}(?:\.\d{1,4})?$/, "Enter a valid amount");

/** The price on a line of a quote, order or invoice: what comes off is a discount, not a line of its own. */
export const unitPriceSchema = z.string().trim()
  .refine((value) => !/^-\d/.test(value), "For a deduction use Discount on total.")
  .regex(/^\d{1,10}(?:\.\d{1,4})?$/, "Enter a valid amount");

/** Positive money input (settlement amounts, receipt/payment totals). */
export const positiveMoneySchema = moneySchema.refine(
  (value) => Number(value) > 0,
  "Amount must be greater than zero",
);

export const projectIdField = z
  .union([z.literal(""), z.string().uuid("Choose a valid project")])
  .optional()
  .default("");

export const itemIdField = z
  .union([z.literal(""), z.string().uuid("Choose a valid inventory item")])
  .optional()
  .default("");

export const amountsIncludeTaxSchema = z.boolean().default(false);

export const discountTypeSchema = z.enum(["none", "percentage", "fixed"]).default("none");
export const discountValueSchema = z
  .union([
    z.literal(""),
    z
      .string()
      .trim()
      // A percentage takes up to 2 decimals and a fixed amount the currency's
      // decimals; both are checked when the document's currency is known.
      .regex(/^\d{1,10}(?:\.\d{1,4})?$/, "Discount must be a positive number"),
  ])
  .transform((val) => (val === "" ? "0" : val))
  .default("0");

/** Discount on the whole document (before VAT): spread into each document's input schema. */
export const documentDiscountShape = {
  documentDiscountType: discountTypeSchema,
  documentDiscountValue: discountValueSchema,
};

export const lineCustomFieldsSchema = z
  .record(
    z.string(),
    z.union([z.string(), z.boolean()]).transform((val) => (typeof val === "boolean" ? (val ? "true" : "false") : val)),
  )
  .optional();

