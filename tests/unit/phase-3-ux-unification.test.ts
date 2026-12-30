import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import {
  getFlatSettingsItems,
  getVisibleSettingsGroups,
  matchesSettingQuery,
  SETTINGS_GROUPS,
} from "../../src/modules/settings/settings-registry";
import { moduleForBusinessPath } from "../../src/core/permissions/module-access";
import { primaryNav } from "../../src/components/app-shell/nav-items";
import { customerInputSchema } from "../../src/modules/customers/customer-input";
import { supplierInputSchema } from "../../src/modules/suppliers/supplier-input";
import { inventoryItemInputSchema } from "../../src/modules/inventory/inventory-item-input";
import { projectInputSchema } from "../../src/modules/projects/project-input";
import { debitNoteInputSchema } from "../../src/modules/debit-notes/debit-note-input";
import { bankTransactionInputSchema } from "../../src/modules/banking/bank-transaction-input";
import { bankTransferInputSchema } from "../../src/modules/banking/bank-transfer-input";
import {
  formatMoney,
  getCurrencyMinorUnit,
  minorToDecimalString,
} from "../../src/core/format";
import {
  minorToCurrencyInput,
  parseCurrencyAmountToMinor,
} from "../../src/modules/currency/conversion";
import { escapeCsvCell } from "../../src/lib/csv-utils";

function walkSourceFiles(dir: string): string[] {
  const results: string[] = [];
  for (const entry of readdirSync(dir)) {
    const full = path.join(dir, entry);
    const stat = statSync(full);
    if (stat.isDirectory()) {
      results.push(...walkSourceFiles(full));
    } else if (entry.endsWith(".ts") || entry.endsWith(".tsx")) {
      results.push(full);
    }
  }
  return results;
}

test("settings registry entries define metadata and enforce RBAC/module visibility", () => {
  const pages = SETTINGS_GROUPS.flatMap((group) => group.items);
  const allEntries = [...pages, ...pages.flatMap((page) => page.tabs ?? [])];
  assert.ok(allEntries.length > 0);
  assert.equal(new Set(allEntries.map((e) => e.id)).size, allEntries.length, "Setting ids must be unique");
  for (const page of pages) {
    assert.ok(page.outside || page.path.startsWith("/settings") || (page.module && page.path.startsWith(`/${page.module}/`)), `Expected /settings path for ${page.id}`);
  }
  for (const entry of allEntries) {
    assert.ok(entry.title.trim().length > 0, `Missing title for ${entry.id}`);
    assert.ok(entry.keywords.trim().length > 0, `Missing keywords for ${entry.id}`);
  }

  const superAdminRequiredIds = new Set(
    allEntries.filter((e) => e.requiresSuperAdmin).map((e) => e.id),
  );
  const adminRequiredIds = new Set(
    allEntries.filter((e) => e.requiresAdmin).map((e) => e.id),
  );
  const personalIds = new Set(
    allEntries.filter((e) => e.isPersonal).map((e) => e.id),
  );

  assert.ok(superAdminRequiredIds.size > 0);

  const regularAdminItems = getFlatSettingsItems({
    businessId: "biz-1",
    isAdmin: true,
    isSuperAdmin: false,
    hasSettingsModule: true,
  });
  for (const superId of superAdminRequiredIds) {
    assert.equal(
      regularAdminItems.some((item) => item.id === superId),
      false,
      `Expected super-admin setting ${superId} hidden for regular admin`,
    );
  }

  const superAdminItems = getFlatSettingsItems({
    businessId: "biz-1",
    isAdmin: true,
    isSuperAdmin: true,
    hasSettingsModule: true,
  });
  for (const superId of superAdminRequiredIds) {
    assert.equal(
      superAdminItems.some((item) => item.id === superId),
      true,
      `Expected super-admin setting ${superId} visible for super admin`,
    );
  }

  const nonAdminItems = getFlatSettingsItems({
    businessId: "biz-1",
    isAdmin: false,
    isSuperAdmin: false,
    hasSettingsModule: true,
  });
  for (const adminId of adminRequiredIds) {
    assert.equal(
      nonAdminItems.some((item) => item.id === adminId),
      false,
      `Expected admin-only setting ${adminId} hidden for non-admin`,
    );
  }

  const noSettingsModItems = getFlatSettingsItems({
    businessId: "biz-1",
    isAdmin: false,
    isSuperAdmin: false,
    hasSettingsModule: false,
  });
  assert.ok(noSettingsModItems.length > 0);
  for (const item of noSettingsModItems) {
    assert.equal(
      personalIds.has(item.id),
      true,
      `Expected only personal settings when settings module hidden, got ${item.id}`,
    );
  }
});
  const nonVatGroups = getVisibleSettingsGroups({ businessId: "biz-1", vatRegistered: false });
  const vatTaxItem = vatGroups.flatMap((g) => g.items).find((i) => i.id === "tax");
  const nonVatTaxItem = nonVatGroups.flatMap((g) => g.items).find((i) => i.id === "tax");
  assert.equal(vatTaxItem?.badge, "VAT registered");
  assert.equal(vatTaxItem?.tone, "success");
  assert.equal(nonVatTaxItem?.badge, "Non-VAT");
  assert.equal(nonVatTaxItem?.tone, "neutral");
});

test("zero native browser confirm/alert/prompt calls exist under src/", () => {
  const srcRoot = path.join(process.cwd(), "src");
  const files = walkSourceFiles(srcRoot);
  const offenders: string[] = [];
  const pattern = /\b(?:window\.)?(?:confirm|alert|prompt)\s*\(/;

  for (const file of files) {
    const content = readFileSync(file, "utf8");
    if (pattern.test(content)) {
      offenders.push(path.relative(process.cwd(), file));
    }
  }

  assert.deepEqual(offenders, []);
});

test("navigation includes inventory adjustments and UAE VAT return; command palette omits broken journal/new", () => {
  const navItems = primaryNav.flatMap((group) => group.items);
  const stockAdj = navItems.find((item) => item.path === "/inventory/adjustments");
  const vatReturn = navItems.find((item) => item.path === "/tax/vat");

  assert.equal(stockAdj?.label, "Stock adjustments");
  assert.equal(stockAdj?.module, "inventory");
  assert.equal(vatReturn?.label, "UAE VAT return");
  assert.equal(vatReturn?.module, "reports");

  const paletteSrc = readFileSync(
    path.join(process.cwd(), "src/components/command-palette.tsx"),
    "utf8",
  );
  assert.equal(paletteSrc.includes("/accounting/journal/new"), false);
});

test("party, item and project input schemas validate minimal payloads", () => {
  assert.equal(
    customerInputSchema.safeParse({ name: "Al Noor Trading", defaultCurrencyCode: "AED" }).success,
    true,
  );
  assert.equal(
    customerInputSchema.safeParse({ name: "A", defaultCurrencyCode: "AED" }).success,
    false,
  );

  assert.equal(
    supplierInputSchema.safeParse({ name: "Desert Supply Co", defaultCurrencyCode: "AED" }).success,
    true,
  );
  assert.equal(
    supplierInputSchema.safeParse({ name: "", defaultCurrencyCode: "AED" }).success,
    false,
  );

  assert.equal(
    inventoryItemInputSchema.safeParse({
      name: "Widget Pro",
      unitId: "pcs",
      salesAccountId: "acct-sales",
      inventoryAssetAccountId: "acct-asset",
      costOfSalesAccountId: "acct-cogs",
    }).success,
    true,
  );
  assert.equal(
    inventoryItemInputSchema.safeParse({
      name: "",
      unitId: "pcs",
      salesAccountId: "acct-sales",
      inventoryAssetAccountId: "acct-asset",
      costOfSalesAccountId: "acct-cogs",
    }).success,
    false,
  );

  assert.equal(
    projectInputSchema.safeParse({
      name: "Marina Fitout",
      code: "",
      customerId: "",
      status: "active",
    }).success,
    true,
  );
  assert.equal(
    projectInputSchema.safeParse({
      name: "",
      code: "",
      customerId: "",
      status: "active",
    }).success,
    false,
  );
});

test("appearance form buttons avoid permission lock", () => {
  const appearanceSrc = readFileSync(
    path.join(process.cwd(), "src/modules/appearance/appearance-form.tsx"),
    "utf8",
  );
  assert.doesNotMatch(appearanceSrc, /<Button[^>]*permission=/);
});

test("Phase 3 UX declutter: admin-only settings, personal appearance route exemption, and one owner per tax fact", () => {
  const allEntries = SETTINGS_GROUPS.flatMap((group) => group.items.flatMap((page) => [page, ...(page.tabs ?? [])]));
  // PDF templates are open to everyone who can open Settings (each person changes their own templates).
  for (const adminSettingId of ["lock-date", "email-connection"]) {
    const entry = allEntries.find((e) => e.id === adminSettingId);
    assert.ok(entry, `Expected ${adminSettingId} in SETTINGS_GROUPS`);
    assert.equal(entry.requiresAdmin, true, `Expected ${adminSettingId} to require admin`);
  }
  assert.equal(allEntries.find((e) => e.id === "document-templates")?.requiresAdmin, undefined);

  assert.equal(moduleForBusinessPath("/b/biz-1/settings/appearance"), null);
  assert.deepEqual(moduleForBusinessPath("/b/biz-1/settings/business-profile"), {
    businessId: "biz-1",
    module: "settings",
  });

  const supplierServiceSrc = readFileSync(
    path.join(process.cwd(), "src/modules/suppliers/supplier-service.ts"),
    "utf8",
  );
  // E-invoicing Phase 0.1: one column per fact, no mirrored TRN/address writes.
  assert.match(supplierServiceSrc, /partyIdentityColumns\(data\)/);
  assert.doesNotMatch(supplierServiceSrc, /taxReference|registeredAddress/);

  const profileServiceSrc = readFileSync(
    path.join(process.cwd(), "src/modules/business-profile/business-profile-service.ts"),
    "utf8",
  );
  assert.match(profileServiceSrc, /(?:UPDATE|INSERT INTO) business_tax_settings/);

  const taxServiceSrc = readFileSync(
    path.join(process.cwd(), "src/modules/tax/tax-settings-service.ts"),
    "utf8",
  );
  // The VAT emirate and the address each have their own field: the Tax page leaves the address alone.
  assert.doesNotMatch(taxServiceSrc, /business_profile/);
});

test("currency minor units support 0-decimal (KRW) and 3-decimal (JOD/IQD/LYD/TND) formatting and parsing", () => {
  assert.equal(getCurrencyMinorUnit("KRW"), 0);
  assert.equal(getCurrencyMinorUnit("JPY"), 0);
  for (const code of ["JOD", "IQD", "LYD", "TND", "KWD", "BHD", "OMR"]) {
    assert.equal(getCurrencyMinorUnit(code), 3, `Expected 3 minor decimals for ${code}`);
  }
  assert.equal(getCurrencyMinorUnit("AED"), 2);

  assert.equal(minorToDecimalString(1500, "KRW"), "1500");
  assert.equal(minorToDecimalString(1500, "JOD"), "1.500");
  assert.equal(minorToCurrencyInput(1500, 3), "1.500");
  assert.equal(parseCurrencyAmountToMinor("1234", 0), 1234);
  assert.equal(parseCurrencyAmountToMinor("1.250", 3), 1250);
  assert.throws(() => parseCurrencyAmountToMinor("12.34", 0));
  assert.match(formatMoney(1500, "JOD"), /1\.500/);
  assert.match(formatMoney(1500, "KRW"), /1,500|1500/);
});

test("CSV cell sanitizer neutralizes formula payloads while preserving numeric values", () => {
  assert.equal(escapeCsvCell("=CMD()"), "'=CMD()");
  assert.equal(escapeCsvCell("+1+2"), "'+1+2");
  assert.equal(escapeCsvCell("@SUM(A1:A2)"), "'@SUM(A1:A2)");
  assert.equal(escapeCsvCell("-CMD()"), "'-CMD()");
  assert.equal(escapeCsvCell("-125.50"), "-125.50");
  assert.equal(escapeCsvCell(42), "42");
  assert.equal(escapeCsvCell('Hello, "World"'), '"Hello, ""World"""');
});

test("debitNoteInputSchema accepts empty string purchaseInvoiceId and preferences setting is personal", () => {
  const valid = debitNoteInputSchema.safeParse({
    supplierId: "00000000-0000-4000-8000-000000000001",
    purchaseInvoiceId: "",
    currencyCode: "AED",
    amountsIncludeTax: false,
    date: "2026-06-01",
    lines: [
      {
        description: "Return item",
        quantity: "1",
        discountType: "none",
        discountValue: "0",
        unitPrice: "100.00",
        expenseAccountId: "acct-5000",
        taxCodeId: "tax-vat-5",
      },
    ],
  });
  assert.equal(valid.success, true);

  const prefs = SETTINGS_GROUPS.flatMap((g) => g.items.flatMap((page) => page.tabs ?? [])).find((e) => e.id === "preferences");
  assert.equal(prefs?.isPersonal, true);
  assert.equal(moduleForBusinessPath("/b/biz-1/settings/preferences"), null);
});

test("banking schemas support 0/2/3-decimal currencies and dead UI files remain removed", () => {
  const bankAccId = "00000000-0000-4000-8000-000000000010";
  const otherAccId = "00000000-0000-4000-8000-000000000020";

  for (const amount of ["12.345", "1000"]) {
    const txRes = bankTransactionInputSchema.safeParse({
      bankAccountId: bankAccId,
      date: "2026-06-01",
      type: "money_out",
      description: "Multi-currency expense",
      lines: [
        {
          accountId: "acct-5000",
          taxCodeId: "tax-vat-5",
          description: "Service fee",
          amount,
        },
      ],
    });
    assert.equal(txRes.success, true, `Expected bankTransactionInputSchema to accept ${amount}`);

    const trRes = bankTransferInputSchema.safeParse({
      fromBankAccountId: bankAccId,
      toBankAccountId: otherAccId,
      date: "2026-06-01",
      amount,
    });
    assert.equal(trRes.success, true, `Expected bankTransferInputSchema to accept ${amount}`);
  }

  assert.equal(existsSync(path.join(process.cwd(), "src/app/admin/confirm-dialog.tsx")), false);
  assert.equal(existsSync(path.join(process.cwd(), "src/components/section-loading.tsx")), false);
});

test("settings hub lists one entry per page; search also reaches each page's other tabs", () => {
  const groups = getVisibleSettingsGroups({ businessId: "biz-1", isAdmin: true, hasSettingsModule: true });
  const cards = groups.flatMap((group) => group.items);
  assert.ok(cards.every((item) => !item.href.includes("?tab=")), "Hub cards link to pages, not tabs");
  assert.equal(new Set(cards.map((item) => item.href)).size, cards.length, "One card per page");

  const flat = getFlatSettingsItems({ businessId: "biz-1", isAdmin: true, hasSettingsModule: true });
  const branding = flat.find((item) => item.id === "business-branding");
  assert.equal(branding?.href, "/b/biz-1/settings/business-profile?tab=branding");
  assert.equal(branding?.pageTitle, "Business details");
  assert.ok(matchesSettingQuery(branding!, "logo"));
  assert.ok(matchesSettingQuery(flat.find((item) => item.id === "numbering")!, "invoice prefix"));
  assert.equal(flat.find((item) => item.id === "email-templates")?.href, "/b/biz-1/settings/email?tab=templates");
  assert.deepEqual(flat.filter((item) => matchesSettingQuery(item, "email templates")).map((item) => item.id), ["email-templates"]);

  const member = getFlatSettingsItems({ businessId: "biz-1", isAdmin: false, hasSettingsModule: true });
  assert.ok(member.some((item) => item.id === "email"), "Members still reach email templates and signature");
  assert.ok(!member.some((item) => item.id === "email-connection"));
});

test("payslip items and departments are in Settings for whoever has payroll, and for nobody else", () => {
  const ids = (options: Partial<Parameters<typeof getFlatSettingsItems>[0]>) => getFlatSettingsItems({ businessId: "biz-1", isAdmin: false, ...options }).map((item) => item.id);
  const payroll = ["payslip-items", "departments"];
  const listed = (options: Parameters<typeof ids>[0]) => payroll.filter((id) => ids(options).includes(id));
  assert.deepEqual(listed({ hasSettingsModule: true, modules: ["settings", "payroll"] }), payroll);
  assert.deepEqual(listed({ hasSettingsModule: true, modules: ["settings", "sales"] }), []);
  assert.deepEqual(listed({ isAdmin: true, isSuperAdmin: true, modules: ["settings"] }), [], "an account without payroll has none, its administrator included");
  assert.deepEqual(listed({ hasSettingsModule: true }), [], "left out when the modules are unknown");
  // The pages belong to payroll, so the command palette offers them without the settings module.
  assert.deepEqual(listed({ hasSettingsModule: false, modules: ["payroll"] }), payroll);

  const group = getVisibleSettingsGroups({ businessId: "biz-1", modules: ["payroll"] }).find((entry) => entry.id === "payroll")!;
  assert.deepEqual(group.items.map((item) => item.href), ["/b/biz-1/payroll/items", "/b/biz-1/payroll/departments", "/b/biz-1/settings/wps"]);
  assert.ok(matchesSettingQuery(group.items[0], "payslip overtime"));
  assert.ok(matchesSettingQuery(group.items[1], "department"));
  assert.ok(!getVisibleSettingsGroups({ businessId: "biz-1", modules: ["settings"] }).some((entry) => entry.id === "payroll"), "no empty group");
  assert.deepEqual(moduleForBusinessPath("/b/biz-1/payroll/items"), { businessId: "biz-1", module: "payroll" });
});

test("the Settings page: four groups of plain names; the search knows the old names and what people call things", () => {
  const all = ["settings", "sales", "purchases", "banking", "payroll", "einvoicing", "accounting"] as const;
  const groups = getVisibleSettingsGroups({ businessId: "biz-1", isAdmin: true, modules: all });
  assert.deepEqual(groups.filter((group) => !group.elsewhere).map((group) => [group.category, group.items.map((item) => item.title)]), [
    ["Business", ["Business details", "Users", "Menu", "Backups", "Activity log"]],
    ["Documents", ["PDF templates", "Email", "Numbering", "Payment terms", "Terms & conditions", "Defaults", "Custom fields", "Units"]],
    ["Money and tax", ["VAT", "E-invoicing", "Bank rules", "Currencies", "Opening balances", "Close the books"]],
    ["Payroll", ["Payslip items", "Departments", "Salary file (WPS)"]],
  ]);
  const found = (query: string) => groups.flatMap((group) => group.searchItems).filter((item) => matchesSettingQuery(item, query)).map((item) => item.title);
  for (const [query, title] of [
    ["business profile", "Business details"], ["customize menu", "Menu"], ["users & permissions", "Users"], ["document defaults", "Defaults"], ["document numbering", "Numbering"],
    ["units of measure", "Units"], ["books setup", "Opening balances"], ["lock date", "Close the books"], ["close the month", "Close the books"], ["iban", "IBAN and bank details"],
    ["gmail", "Email"], ["trade licence", "Business details"], ["delete a business", "Rename or delete a business"], ["my account", "My account"], ["prices include vat", "Defaults"],
  ]) assert.ok(found(query).includes(title), `${query} finds ${title}`);
  assert.ok(!found("error log").includes("Error log"), "for the platform admin only");
  assert.equal(groups.flatMap((group) => group.items).find((item) => item.id === "businesses")?.href, "/businesses");
});
