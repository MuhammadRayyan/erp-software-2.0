export const vatCategories = [
  "standard",
  "zero_rated",
  "exempt",
  "out_of_scope",
  "reverse_charge",
  "import",
] as const;

export type VatCategory = (typeof vatCategories)[number];

export type TaxDirection = "sales" | "purchases" | "both";

export const emirates = [
  "abu_dhabi",
  "dubai",
  "sharjah",
  "ajman",
  "umm_al_quwain",
  "ras_al_khaimah",
  "fujairah",
] as const;

export type Emirate = (typeof emirates)[number];

export const emirateLabels: Record<Emirate, string> = {
  abu_dhabi: "Abu Dhabi",
  dubai: "Dubai",
  sharjah: "Sharjah",
  ajman: "Ajman",
  umm_al_quwain: "Umm Al Quwain",
  ras_al_khaimah: "Ras Al Khaimah",
  fujairah: "Fujairah",
};

export const vatCategoryLabels: Record<VatCategory, string> = {
  standard: "Standard",
  zero_rated: "Zero Rated",
  exempt: "Exempt",
  out_of_scope: "Out of Scope",
  reverse_charge: "Reverse Charge",
  import: "Import",
};

export const taxDirectionLabels: Record<TaxDirection, string> = {
  sales: "Sales",
  purchases: "Purchases",
  both: "Both",
};

export const vatReportBuckets = [
  { id: "standard_sales", label: "Standard-rated supplies", section: "sales" },
  { id: "zero_rated_sales", label: "Zero-rated supplies", section: "sales" },
  { id: "exempt_sales", label: "Exempt supplies", section: "sales" },
  { id: "reverse_charge_output", label: "Reverse-charge output VAT", section: "sales" },
  { id: "import_output", label: "Import VAT (self-assessed output)", section: "sales" },
  { id: "standard_purchases", label: "Standard-rated purchases / expenses", section: "purchases" },
  { id: "import_purchases", label: "Import purchases", section: "purchases" },
  { id: "reverse_charge_purchases", label: "Reverse-charge purchases", section: "purchases" },
] as const;

export type VatReportBucket = (typeof vatReportBuckets)[number]["id"];

export const vatAdjustmentBuckets = ["output_vat_adjustment", "input_vat_adjustment"] as const;

/**
 * Purchases on which the buyer self-assesses VAT: the supplier charges none,
 * the business accounts for output VAT (VAT201 Box 3 for reverse charge,
 * Box 6 for imported goods) and recovers it as input VAT (Box 10) when the
 * tax code is recoverable. The supplier is owed the net price only.
 */
export function isSelfAssessedVatCategory(category: string | null | undefined) {
  return category === "reverse_charge" || category === "import";
}

export function categoryIsVatAffecting(category: VatCategory | null) {
  return category !== "out_of_scope";
}

export function directionAllows(configured: TaxDirection, used: Exclude<TaxDirection, "both">) {
  return configured === "both" || configured === used;
}

/** Self-assessed VAT (reverse charge, import) is purchase-only: a sale cannot carry it. */
export const SELF_ASSESSED_ON_SALES_ERROR = "Reverse-charge and import tax codes are for purchases only. Choose a sales tax code for this line.";

/**
 * Whether a tax code can be used on a document of this direction: its direction
 * allows it and, on sales, it is not self-assessed (older codes saved with
 * direction "both" stay usable on purchases only).
 */
export function taxCodeUsableFor(code: { direction: string; vatCategory?: string | null; vat_category?: string | null }, used: Exclude<TaxDirection, "both">) {
  const category = code.vatCategory ?? code.vat_category ?? null;
  if (!directionAllows(code.direction as TaxDirection, used)) return false;
  return !(used === "sales" && isSelfAssessedVatCategory(category));
}
