import { assertMutationPermission } from "@/core/permissions/mutation-permissions";
import { randomUUID } from "node:crypto";
import { cache } from "react";
import { asc, eq, inArray, or } from "drizzle-orm";
import { getBusinessDb } from "@/core/db/business";
import { accounts, taxCodes } from "@/core/db/business-schema";
import { recordActivity } from "@/modules/activity-log/activity-log-service";
import { isExportTaxCode, taxCodeInputSchema, type TaxCodeInput } from "../tax-code-input";
import { checkEInvoicesAgain } from "@/modules/einvoicing/outbox/refresh";

function rateToBasisPoints(rate: string) {
  const [whole, fraction = ""] = rate.split(".");
  const value = Number(whole) * 100 + Number(fraction.padEnd(2, "0"));
  if (!Number.isInteger(value) || value < 0 || value > 10_000) {
    throw new Error("Tax rate must be between 0% and 100%.");
  }
  return value;
}

function validateTaxAccount(
  businessId: string,
  userId: string,
  rateBasisPoints: number,
  accountId: string,
  expectedType: "asset" | "liability",
  label: string,
) {
  if (rateBasisPoints === 0 || !accountId) return null;
  const account = getBusinessDb(businessId, userId).db
    .select()
    .from(accounts)
    .where(eq(accounts.id, accountId))
    .get();
  if (!account || !account.isActive || account.type !== expectedType) {
    throw new Error(`The selected ${label} is missing, inactive, or not an ${expectedType}.`);
  }
  return account.id;
}

export const listTaxCodes = cache((businessId: string, userId: string) => {
  return getBusinessDb(businessId, userId).db
    .select()
    .from(taxCodes)
    .orderBy(asc(taxCodes.rateBasisPoints), asc(taxCodes.name))
    .all();
});

export function createTaxCode(businessId: string, userId: string, input: TaxCodeInput) {
  assertMutationPermission(businessId, userId, "settings", "edit");
  const data = taxCodeInputSchema.parse(input);
  const rateBasisPoints = rateToBasisPoints(data.rate);
  validateClassification(data.vatCategory, data.direction, rateBasisPoints, data.isRecoverable);
  const salesTaxAccountId = validateTaxAccount(
    businessId,
    userId,
    rateBasisPoints,
    data.salesTaxAccountId,
    "liability",
    "a sales tax liability account",
  );
  const purchaseTaxAccountId = validateTaxAccount(
    businessId,
    userId,
    rateBasisPoints,
    data.purchaseTaxAccountId,
    "asset",
    "a purchase tax asset account",
  );
  validateRequiredMappings(data, rateBasisPoints, salesTaxAccountId, purchaseTaxAccountId);
  const now = new Date().toISOString();
  const id = randomUUID();
  const context = getBusinessDb(businessId, userId);
  context.db
    .insert(taxCodes)
    .values({
      id,
      name: data.name,
      rateBasisPoints,
      direction: data.direction,
      vatCategory: data.vatCategory,
      salesTaxAccountId,
      purchaseTaxAccountId,
      isRecoverable: data.isRecoverable,
      isActive: data.isActive,
      exemptionReasonCode: data.vatCategory === "exempt" ? data.exemptionReasonCode || null : null,
      isExport: isExportTaxCode(data),
      createdAt: now,
      updatedAt: now,
    })
    .run();
  logTaxCodeActivity(businessId, userId, context.sqlite, "created", id, `Created tax code "${data.name}"`, data, rateBasisPoints);
}

function logTaxCodeActivity(
  businessId: string,
  userId: string,
  sqlite: ReturnType<typeof getBusinessDb>["sqlite"],
  action: "created" | "updated",
  taxCodeId: string,
  summary: string,
  data: TaxCodeInput,
  rateBasisPoints: number,
  previous?: Record<string, unknown>,
) {
  recordActivity(businessId, {
    userId,
    action,
    entityType: "tax_code",
    entityId: taxCodeId,
    entityNumber: data.name,
    summary,
    details: { name: data.name, rateBasisPoints, vatCategory: data.vatCategory, direction: data.direction, isActive: data.isActive, isExport: isExportTaxCode(data), ...(previous ? { previous } : {}) },
    sqlite,
  });
}

export function updateTaxCode(
  businessId: string,
  userId: string,
  taxCodeId: string,
  input: TaxCodeInput,
) {
  assertMutationPermission(businessId, userId, "settings", "edit");
  const data = taxCodeInputSchema.parse(input);
  const rateBasisPoints = rateToBasisPoints(data.rate);
  validateClassification(data.vatCategory, data.direction, rateBasisPoints, data.isRecoverable);
  const salesTaxAccountId = validateTaxAccount(
    businessId,
    userId,
    rateBasisPoints,
    data.salesTaxAccountId,
    "liability",
    "a sales tax liability account",
  );
  const purchaseTaxAccountId = validateTaxAccount(
    businessId,
    userId,
    rateBasisPoints,
    data.purchaseTaxAccountId,
    "asset",
    "a purchase tax asset account",
  );
  validateRequiredMappings(data, rateBasisPoints, salesTaxAccountId, purchaseTaxAccountId);
  const context = getBusinessDb(businessId, userId);
  const current = context.db.select().from(taxCodes).where(eq(taxCodes.id, taxCodeId)).get();
  if (!current) throw new Error("Tax code not found.");
  // Posted documents recalculate from the code when they are credited or corrected: a new rate means a new code.
  if (
    (current.rateBasisPoints !== rateBasisPoints || current.vatCategory !== data.vatCategory) &&
    context.sqlite.prepare("SELECT 1 FROM tax_entries WHERE tax_code_id = ? LIMIT 1").get(taxCodeId)
  ) {
    throw new Error(`"${current.name}" is used on posted documents, so its rate and VAT category can't change. Add a new tax code and deactivate this one.`);
  }
  context.db
    .update(taxCodes)
    .set({
      name: data.name,
      rateBasisPoints,
      direction: data.direction,
      vatCategory: data.vatCategory,
      salesTaxAccountId,
      purchaseTaxAccountId,
      isRecoverable: data.isRecoverable,
      isActive: data.isActive,
      exemptionReasonCode: data.vatCategory === "exempt" ? data.exemptionReasonCode || null : null,
      isExport: isExportTaxCode(data),
      updatedAt: new Date().toISOString(),
    })
    .where(eq(taxCodes.id, taxCodeId))
    .run();
  const otherChanges =
    current.name !== data.name ||
    current.rateBasisPoints !== rateBasisPoints ||
    current.direction !== data.direction ||
    current.vatCategory !== data.vatCategory ||
    current.isRecoverable !== data.isRecoverable ||
    current.isExport !== isExportTaxCode(data) ||
    (current.salesTaxAccountId ?? null) !== salesTaxAccountId ||
    (current.purchaseTaxAccountId ?? null) !== purchaseTaxAccountId;
  const summary = current.isActive !== data.isActive && !otherChanges
    ? `${data.isActive ? "Activated" : "Deactivated"} tax code "${data.name}"`
    : `Updated tax code "${data.name}"${current.isActive !== data.isActive ? ` (${data.isActive ? "activated" : "deactivated"})` : ""}`;
  logTaxCodeActivity(businessId, userId, context.sqlite, "updated", taxCodeId, summary, data, rateBasisPoints, {
    name: current.name,
    rateBasisPoints: current.rateBasisPoints,
    vatCategory: current.vatCategory,
    direction: current.direction,
    isActive: current.isActive,
    isExport: current.isExport,
  });
  checkEInvoicesAgain(businessId, userId);
}

// Push the is_active filter to SQL instead of JS to avoid a full table scan.
// Also cached so repeated calls within the same request are free.
// `usedIds`: the codes on the document that is opened, shown by name although inactive.
export const getActiveTaxCodes = cache((businessId: string, userId: string, usedIds: readonly string[] = []) => {
  return getBusinessDb(businessId, userId).db
    .select()
    .from(taxCodes)
    .where(or(eq(taxCodes.isActive, true), inArray(taxCodes.id, [...usedIds])))
    .orderBy(asc(taxCodes.rateBasisPoints), asc(taxCodes.name))
    .all();
});

function validateClassification(
  category: "standard" | "zero_rated" | "exempt" | "out_of_scope" | "reverse_charge" | "import",
  direction: "sales" | "purchases" | "both",
  rateBasisPoints: number,
  isRecoverable: boolean,
) {
  if (["zero_rated", "exempt", "out_of_scope"].includes(category) && rateBasisPoints !== 0) {
    throw new Error("Zero Rated, Exempt, and Out-of-Scope tax codes must use a 0% rate.");
  }
  // Self-assessed VAT: the buyer accounts for it, so a sale can never carry it.
  if (["reverse_charge", "import"].includes(category) && direction !== "purchases") {
    throw new Error("Reverse-charge and import tax codes are for purchases only. Set \"Used for\" to Purchases.");
  }
  if (isRecoverable && direction === "sales") {
    throw new Error("A Sales-only tax code cannot be marked recoverable.");
  }
}

function validateRequiredMappings(
  data: ReturnType<typeof taxCodeInputSchema.parse>,
  rateBasisPoints: number,
  salesTaxAccountId: string | null,
  purchaseTaxAccountId: string | null,
) {
  if (rateBasisPoints === 0) return;
  if (["sales", "both"].includes(data.direction) && data.vatCategory !== "import" && !salesTaxAccountId) {
    throw new Error("Choose a sales tax liability account for this tax code.");
  }
  if (["purchases", "both"].includes(data.direction) && data.isRecoverable && !purchaseTaxAccountId) {
    throw new Error("Choose a purchase tax asset account for recoverable VAT.");
  }
  if (data.vatCategory === "reverse_charge" && !salesTaxAccountId) {
    throw new Error("Reverse-Charge tax codes require an output VAT liability account.");
  }
}
