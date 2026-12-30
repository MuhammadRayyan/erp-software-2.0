import "server-only";
import { APPROVAL_QUEUE_PATH, EINVOICING_PATH, getAllConfigurableNavPaths } from "@/components/app-shell/nav-customization";
import { getBusinessDb } from "@/core/db/business";
import { assertBusinessAdministrator } from "@/core/permissions/mutation-permissions";
import { insertAccountRow } from "@/modules/accounting/services/account-group-service";
import { getFormDefaults, storeFormDefaults } from "@/modules/form-defaults/form-defaults-service";
import { PURCHASES_WITH_PRICES } from "@/modules/form-defaults/side-defaults-service";
import { storeShortMenu } from "@/modules/preferences/nav-customization-service";

/** What a small business spends money on, beside the standard chart. */
const COSTS = [
  ["acct-rent", "Rent"],
  ["acct-fuel-vehicles", "Fuel and vehicles"],
  ["acct-phone-internet", "Phone and internet"],
  ["acct-electricity-water", "Electricity and water"],
  ["acct-bank-charges", "Bank charges"],
  ["acct-government-fees", "Government fees and visas"],
  ["acct-tools-parts", "Tools and spare parts"],
  ["acct-marketing", "Marketing"],
  ["acct-insurance", "Insurance"],
  ["acct-travel", "Travel"],
] as const;

/** Say the same as a code that stays; inactive, so that one can still be switched on (an exporter's own code). */
const TWIN_TAX_CODES = ["tax-uae-vat-5-sales", "tax-uae-vat-5-purchases", "tax-out-of-scope", "tax-zero-rated-export-sales"];

/** The menu of the first day. The rest shows by itself once it has records, or is ticked in Settings → Menu. */
const FIRST_MENU = new Set([
  "/overview", "/customers", "/sales/quotes", "/sales/invoices", "/sales/receipts", "/suppliers", "/purchases/invoices", "/purchases/payments",
  "/banking/accounts", "/payroll/employees", "/payroll/payslips", "/reports", "/tax/vat",
  // Shown by a switch of their own.
  APPROVAL_QUEUE_PATH, EINVOICING_PATH,
]);

/** What a business made with "New business" starts with. One brought over from Manager or from a backup keeps its own. */
export function setUpNewBusiness(businessId: string, userId: string) {
  assertBusinessAdministrator(businessId, userId);
  const { sqlite } = getBusinessDb(businessId, userId);
  sqlite.transaction(() => {
    const now = new Date().toISOString();
    for (const [id, name] of COSTS) insertAccountRow(sqlite, { id, name, type: "expense", subtype: "operating_expense", isSystem: false, now, orIgnore: true });
    insertAccountRow(sqlite, { id: "acct-owners-money", name: "Owner's money", type: "equity", subtype: "equity", isSystem: false, now, orIgnore: true });
    sqlite.prepare("UPDATE tax_codes SET is_active = 0, updated_at = ? WHERE id IN (SELECT value FROM json_each(?))").run(now, JSON.stringify(TWIN_TAX_CODES));
    // A supplier's tax invoice lists its prices without the VAT.
    for (const form of PURCHASES_WITH_PRICES) storeFormDefaults(sqlite, form, { ...getFormDefaults(businessId, userId, form), amountsIncludeTax: false });
    storeShortMenu(sqlite, [...getAllConfigurableNavPaths()].filter((path) => !FIRST_MENU.has(path)));
  })();
}
