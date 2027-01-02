import { assertMutationPermission } from "@/core/permissions/mutation-permissions";
import { randomUUID } from "node:crypto";
import { cache } from "react";
import type Database from "better-sqlite3";
import { asc, eq, inArray, or } from "drizzle-orm";
import { getBusinessDb } from "@/core/db/business";
import { taxCodes } from "@/core/db/business-schema";
import { recordActivity } from "@/modules/activity-log/activity-log-service";
import { isExportTaxCode, taxCodeInputSchema, type TaxCodeInput } from "../tax-code-input";
import { isReferenced } from "@/core/db/references";
import { assertNameFree } from "@/lib/same-name";
import { rateBasisPointsToPercent } from "../calculations/money";
import { whatChanged } from "@/modules/activity-log/what-changed";
import { OWN_TAX_CODE_IDS } from "@/modules/tax/default-tax-code";
import { taxDirectionLabels, vatCategoryLabels } from "@/modules/tax/uae-vat-config";
import { accountsForUse, type AccountForUse } from "./account-use-service";
import { checkEInvoicesAgain } from "@/modules/einvoicing/outbox/refresh";

function rateToBasisPoints(rate: string) {
  const [whole, fraction = ""] = rate.split(".");
  const value = Number(whole) * 100 + Number(fraction.padEnd(2, "0"));
  if (!Number.isInteger(value) || value < 0 || value > 10_000) {
    throw new Error("Tax rate must be between 0% and 100%.");
  }
  return value;
}

/** Whether VAT may be kept in this account: one of its side that no other part of the app keeps (bank, customers, suppliers, stock, payroll). */
const holdsVat = (account: AccountForUse, type: "asset" | "liability") => account.type === type && (!account.control || account.control === "vat");

/**
 * The accounts a tax code can be given, the ones it has already (also wrong
 * ones, to be seen and put right), and the two a new one starts with.
 */
export function getTaxCodeAccounts(businessId: string, userId: string) {
  const { sqlite } = getBusinessDb(businessId, userId);
  const all = [...accountsForUse(sqlite).values()].sort((a, b) => a.name.localeCompare(b.name));
  const codes = sqlite.prepare("SELECT sales_tax_account_id AS sales, purchase_tax_account_id AS purchases FROM tax_codes").all() as { sales: string | null; purchases: string | null }[];
  const settings = sqlite.prepare("SELECT vat_output_account_id AS sales, input_vat_account_id AS purchases FROM business_accounting_settings WHERE id = 'default'").get() as { sales: string | null; purchases: string | null } | undefined;
  const side = (type: "asset" | "liability", key: "sales" | "purchases") => {
    const used = new Set(codes.map((code) => code[key]));
    return all.filter((account) => (account.isActive && holdsVat(account, type)) || used.has(account.id))
      .map((account) => ({ id: account.id, name: account.name, fits: account.isActive && holdsVat(account, type) }));
  };
  const [sales, purchases] = [side("liability", "sales"), side("asset", "purchases")];
  const start = (accounts: typeof sales, id: string | null | undefined) => (accounts.some((account) => account.id === id && account.fits) ? id! : "");
  return { sales, purchases, defaultSalesAccountId: start(sales, settings?.sales), defaultPurchaseAccountId: start(purchases, settings?.purchases) };
}

function validateTaxAccount(
  businessId: string,
  userId: string,
  rateBasisPoints: number,
  accountId: string,
  expectedType: "asset" | "liability",
  label: string,
  /** The account the code has already: it stays until another one is chosen. */
  currentId?: string | null,
) {
  if (rateBasisPoints === 0 || !accountId) return null;
  if (accountId === currentId) return accountId;
  const { sqlite } = getBusinessDb(businessId, userId);
  const account = accountsForUse(sqlite).get(accountId);
  if (!account || !account.isActive || account.type !== expectedType) {
    throw new Error(`The selected ${label} is missing, inactive, or not an ${expectedType}.`);
  }
  if (!holdsVat(account, expectedType)) {
    const own = sqlite.prepare(`SELECT a.name FROM accounts a JOIN business_accounting_settings s ON a.id = s.${expectedType === "liability" ? "vat_output_account_id" : "input_vat_account_id"}`).pluck().get() as string | undefined;
    throw new Error(`${account.name} can't keep VAT.${own ? ` Choose ${own}.` : ""}`);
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

const listTaxCodeNames = (sqlite: Database.Database) => sqlite.prepare("SELECT id, name, is_active AS isActive FROM tax_codes").all() as { id: string; name: string; isActive: number }[];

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
  assertNameFree(listTaxCodeNames(context.sqlite), "tax code", data.name);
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
  const context = getBusinessDb(businessId, userId);
  const current = context.db.select().from(taxCodes).where(eq(taxCodes.id, taxCodeId)).get();
  if (!current) throw new Error("Tax code not found.");
  assertNameFree(listTaxCodeNames(context.sqlite), "tax code", data.name, current);
  const rateBasisPoints = rateToBasisPoints(data.rate);
  validateClassification(data.vatCategory, data.direction, rateBasisPoints, data.isRecoverable);
  const salesTaxAccountId = validateTaxAccount(
    businessId,
    userId,
    rateBasisPoints,
    data.salesTaxAccountId,
    "liability",
    "a sales tax liability account",
    current.salesTaxAccountId,
  );
  const purchaseTaxAccountId = validateTaxAccount(
    businessId,
    userId,
    rateBasisPoints,
    data.purchaseTaxAccountId,
    "asset",
    "a purchase tax asset account",
    current.purchaseTaxAccountId,
  );
  validateRequiredMappings(data, rateBasisPoints, salesTaxAccountId, purchaseTaxAccountId);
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
  const accountName = (id: string | null) => (id ? (context.sqlite.prepare("SELECT name FROM accounts WHERE id = ?").pluck().get(id) as string | undefined) : undefined);
  const changed = whatChanged([
    { label: "Name", from: current.name, to: data.name },
    { label: "Rate", from: `${rateBasisPointsToPercent(current.rateBasisPoints)}%`, to: `${rateBasisPointsToPercent(rateBasisPoints)}%` },
    { label: "Used for", from: taxDirectionLabels[current.direction], to: taxDirectionLabels[data.direction] },
    { label: "VAT category", from: current.vatCategory && vatCategoryLabels[current.vatCategory], to: vatCategoryLabels[data.vatCategory] },
    { label: "Sales tax account", from: accountName(current.salesTaxAccountId), to: accountName(salesTaxAccountId) },
    { label: "Purchase tax account", from: accountName(current.purchaseTaxAccountId), to: accountName(purchaseTaxAccountId) },
    { label: "Claimable", from: current.isRecoverable, to: data.isRecoverable },
    { label: "Export", from: current.isExport, to: isExportTaxCode(data) },
    { label: "Exemption reason", from: current.exemptionReasonCode, to: data.vatCategory === "exempt" ? data.exemptionReasonCode : "" },
  ]);
  const summary = current.isActive !== data.isActive && !changed
    ? `${data.isActive ? "Activated" : "Deactivated"} tax code "${data.name}"`
    : `Updated tax code "${data.name}"${current.isActive !== data.isActive ? ` (${data.isActive ? "activated" : "deactivated"})` : ""}: ${changed || "nothing changed"}`;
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

/** Deletes a tax code nothing uses: no document, rule, item or start value. */
export function deleteTaxCode(businessId: string, userId: string, taxCodeId: string) {
  assertMutationPermission(businessId, userId, "settings", "edit");
  const { db, sqlite } = getBusinessDb(businessId, userId);
  const code = db.select().from(taxCodes).where(eq(taxCodes.id, taxCodeId)).get();
  if (!code) return;
  if (OWN_TAX_CODE_IDS.includes(taxCodeId)) throw new Error(`The app itself uses "${code.name}", so it can't be deleted. Deactivate it instead.`);
  sqlite.transaction(() => {
    if (isReferenced(sqlite, taxCodeId, /tax_code_id$/, ["tax_codes"]) || sqlite.prepare("SELECT 1 FROM form_defaults WHERE instr(payload_json, ?) > 0 LIMIT 1").get(taxCodeId)) {
      throw new Error(`"${code.name}" is in use, so it can't be deleted. Deactivate it instead.`);
    }
    db.delete(taxCodes).where(eq(taxCodes.id, taxCodeId)).run();
    recordActivity(businessId, {
      userId, action: "deleted", entityType: "tax_code", entityId: taxCodeId, entityNumber: code.name,
      summary: `Deleted tax code "${code.name}"`, details: { name: code.name, rateBasisPoints: code.rateBasisPoints, vatCategory: code.vatCategory, direction: code.direction }, sqlite,
    });
  }).immediate();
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
