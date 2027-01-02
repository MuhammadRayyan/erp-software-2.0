import assert from "node:assert/strict";
import { test } from "node:test";
import Database from "better-sqlite3";
import { migrateBusinessDatabase } from "../../src/core/db/business-migrations";
import { primaryNav } from "../../src/components/app-shell/nav-items";
import {
  completeNavGroups,
  getAllConfigurableNavPaths,
  isNavPathVisible,
  nextCustomGroupKey,
  normalizeHiddenNavPaths,
  normalizeNavGroups,
  resolveDefaultLandingPath,
  resolveNavGroups,
} from "../../src/components/app-shell/nav-customization";
import {
  pickAutoExchangeRate,
  type DocumentRateOption,
} from "../../src/modules/currency/document-currency-fields";
import { farFromLastRate } from "../../src/modules/currency/rates";
import { resolveRateSnapshot } from "../../src/modules/currency/validation";
import { setOtherCurrencies } from "../support/other-currencies";

test("nav customization normalizes hidden items and resolves landing fallback safely", () => {
  const allPaths = getAllConfigurableNavPaths();
  assert.ok(allPaths.has("/overview"));
  assert.ok(allPaths.has("/payroll/end-of-service"));

  const groups = resolveNavGroups(null);
  const hrGroup = groups.find((g) => g.label === "HR & payroll");
  assert.ok(hrGroup);
  assert.deepEqual(
    hrGroup.items.map((i) => i.path),
    ["/payroll/employees", "/payroll/payslips", "/payroll/payments", "/payroll/advances", "/payroll/end-of-service"],
  );

  const normalized = normalizeHiddenNavPaths([
    "/payroll/end-of-service",
    "/payroll/end-of-service",
    "/not-a-real-path",
    123,
    "/overview",
  ]);
  assert.deepEqual(normalized, ["/overview", "/payroll/end-of-service"]);

  assert.equal(isNavPathVisible("/customers", ["/payroll/end-of-service"]), true);
  assert.equal(isNavPathVisible("/payroll/end-of-service", ["/payroll/end-of-service"]), false);

  assert.equal(resolveDefaultLandingPath(["/overview"]), "/customers");
  assert.equal(resolveDefaultLandingPath([...allPaths]), "/settings");
});

const pathsOf = (groups: { key: string; items: string[] }[], key: string) => groups.find((group) => group.key === key)?.items;

test("menu layout: nothing stored, or nothing usable, is exactly the default setup", () => {
  const expected = primaryNav.map((group) => ({ label: group.label, items: group.items.map((item) => item.path) }));
  for (const raw of [null, undefined, "x", 7, {}, [], [null, 3, "sales", { key: 5 }, { key: "nope", items: ["/overview"] }, { key: "custom-1", label: "  ", items: ["/customers"] }]]) {
    assert.equal(normalizeNavGroups(raw), null);
    assert.deepEqual(resolveNavGroups(raw as never).map((group) => ({ label: group.label, items: group.items.map((item) => item.path) })), expected);
  }
  assert.equal(normalizeNavGroups(completeNavGroups(null)), null, "arranging back to the default stores nothing");
});

test("menu layout: own order and groups are kept, unknown and repeated entries dropped, every item placed once", () => {
  const longName = "A very long group name that keeps going and going and going";
  const saved = normalizeNavGroups([
    { key: "custom-2", label: longName, items: ["/sales/invoices", "/not-a-real-path", "/sales/invoices", 9] },
    { key: "purchases", label: "Renamed", items: ["/purchases/orders", "/suppliers", "/sales/invoices"] },
    { key: "purchases", items: ["/customers"] },
    { key: "custom-5", label: "Empty", items: "oops" },
  ])!;
  const own = saved.find((group) => group.key === "custom-2")!;
  assert.equal(own.label, longName.slice(0, 40).trim());
  assert.deepEqual(own.items, ["/sales/invoices"], "unknown and repeated items dropped");
  assert.equal("label" in saved.find((group) => group.key === "purchases")!, false, "default groups keep their own name");
  assert.deepEqual(pathsOf(saved, "purchases")!.filter((path) => ["/purchases/orders", "/suppliers"].includes(path)), ["/purchases/orders", "/suppliers"]);
  assert.deepEqual(pathsOf(saved, "custom-5"), []);
  const placed = saved.flatMap((group) => group.items);
  assert.equal(new Set(placed).size, placed.length);
  assert.deepEqual(new Set(placed), getAllConfigurableNavPaths());
  assert.deepEqual(normalizeNavGroups(JSON.parse(JSON.stringify(saved))), saved, "saving again changes nothing");
  assert.equal(nextCustomGroupKey(saved), "custom-6");
});

test("menu layout: an item or group added by a newer release appears in its default place", () => {
  // Saved before Pro formas, Receipts and the whole Reports group existed, with Sales turned round.
  const before = completeNavGroups(null)
    .filter((group) => group.key !== "reports")
    .map((group) => group.key === "sales"
      ? { ...group, items: group.items.filter((path) => !["/sales/proformas", "/sales/receipts", "/customers"].includes(path)).reverse() }
      : group)
    .reverse();
  const now = completeNavGroups(before);
  const sales = pathsOf(now, "sales")!;
  assert.equal(sales.indexOf("/sales/proformas"), sales.indexOf("/sales/quotes") + 1, "after the last of the items it follows by default");
  assert.equal(sales[0], "/customers", "first by default, so first");
  assert.ok(sales.includes("/sales/receipts"));
  assert.equal(now[now.findIndex((group) => group.key === "reports") - 1].key, "general", "after the last of the groups it follows by default");
});

test("menu layout: deleting a group returns its items to their default places", () => {
  const defaults = completeNavGroups(null);
  const moved = [
    ...defaults.map((group) => ({ ...group, items: group.items.filter((path) => !["/customers", "/sales/orders", "/projects"].includes(path)) })),
    { key: "custom-1", label: "Daily", items: ["/projects", "/sales/orders", "/customers"] },
  ];
  assert.deepEqual(pathsOf(normalizeNavGroups(moved)!, "projects"), [], "an emptied default group stays, without items");
  assert.equal(normalizeNavGroups(moved.filter((group) => group.key !== "custom-1")), null);
});

test("menu layout: the General group gets a heading once it is not first", () => {
  assert.equal(resolveNavGroups(null)[0].label, undefined);
  const turned = resolveNavGroups([...completeNavGroups(null)].reverse());
  assert.equal(turned.at(-1)!.label, "General");
});

test("pickAutoExchangeRate selects exact/latest rate on or before relevantDate and prefers CBUAE", () => {
  const rates: DocumentRateOption[] = [
    { id: "r1", currencyCode: "USD", rateDate: "2026-08-01", rateToBase: "3.6700", source: "Manual", sourceReference: null },
    { id: "r2", currencyCode: "USD", rateDate: "2026-08-27", rateToBase: "3.6720", source: "Manual", sourceReference: null },
    { id: "r3", currencyCode: "USD", rateDate: "2026-08-27", rateToBase: "3.6725", source: "CBUAE", sourceReference: "CBUAE" },
    { id: "r4", currencyCode: "USD", rateDate: "2026-09-10", rateToBase: "3.6800", source: "CBUAE", sourceReference: "CBUAE" },
  ];

  // Exact tax date matches CBUAE over Manual on the same date
  const pick = (currencyCode: string, date: string, bankRate = false) => pickAutoExchangeRate(rates, currencyCode, date, { baseCurrencyCode: "AED", bankRate });
  assert.equal(pick("USD", "2026-08-27")?.id, "r3");
  // Before the Central Bank's first: the dollar's fixed rate, not another one; money received or paid takes the newest
  assert.deepEqual(pick("USD", "2026-08-26"), { rateToBase: "3.6725", rateDate: "2026-08-26", source: "CBUAE" });
  assert.equal(pick("USD", "2026-08-26", true)?.id, "r1");
  // Without a fixed rate another one counts, unless it was typed on a receipt or payment
  rates.push({ id: "e1", currencyCode: "GBP", rateDate: "2026-08-01", rateToBase: "4.90", source: "Manual", sourceReference: null }, { id: "e2", currencyCode: "GBP", rateDate: "2026-08-20", rateToBase: "4.60", source: "Manual", sourceReference: "Receipt or payment" });
  assert.deepEqual([pick("GBP", "2026-08-27")?.id, pick("GBP", "2026-08-27", true)?.id, pick("GBP", "2026-07-01")], ["e1", "e2", undefined]);
  // Missing currency returns undefined
  assert.equal(pick("EUR", "2026-08-27"), undefined);
});

test("the server gives a document the very rate its form shows, for any list, date, VAT and money moved", () => {
  const sqlite = new Database(":memory:");
  migrateBusinessDatabase(sqlite, "fx-same-rate");
  setOtherCurrencies(sqlite);
  sqlite.prepare("UPDATE business_tax_settings SET vat_registered = 1, default_supply_emirate = 'dubai' WHERE id = 'default'").run();
  const taxCode = (category: string) => sqlite.prepare("SELECT id FROM tax_codes WHERE vat_category = ? LIMIT 1").pluck().get(category) as string;
  const add = sqlite.prepare("INSERT INTO exchange_rates (id, currency_code, rate_date, rate_to_base, source, source_reference, created_at) VALUES (?, ?, ?, ?, ?, ?, '2026-12-29T00:00:00.000Z')");
  const seen = new Set<string>();
  sqlite.prepare("INSERT OR IGNORE INTO currencies (code, name, symbol, minor_unit, is_active, is_base, created_at, updated_at) VALUES ('EUR', 'Euro', '', 2, 1, 0, '2026-12-29', '2026-12-29')").run();
  sqlite.prepare("UPDATE currencies SET is_active = 1 WHERE code IN ('EUR', 'USD')").run();
  const possible = [
    { rateDate: "2026-12-10", source: "CBUAE", sourceReference: null },
    { rateDate: "2026-12-12", source: "Manual", sourceReference: null },
    { rateDate: "2026-12-14", source: "Manual", sourceReference: "Receipt or payment" },
    { rateDate: "2026-12-16", source: "CBUAE", sourceReference: null },
    { rateDate: "2026-12-16", source: "Manual", sourceReference: null },
  ] as const;
  for (let mask = 0; mask < 2 ** possible.length; mask++) {
    for (const currencyCode of ["EUR", "USD"]) {
      sqlite.prepare("DELETE FROM exchange_rates").run();
      const rates: DocumentRateOption[] = possible.flatMap((rate, index) => (mask & (1 << index) ? [{ ...rate, id: `r${index}`, currencyCode, rateToBase: `4.${index + 1}` }] : []));
      for (const rate of rates) add.run(rate.id, currencyCode, rate.rateDate, rate.rateToBase, rate.source, rate.sourceReference);
      for (const relevantDate of ["2026-12-09", "2026-12-13", "2026-12-15", "2026-12-16", "2026-12-20"]) {
        for (const kind of ["standard", "out_of_scope", "bank"]) {
          const bankRate = kind === "bank";
          const shown = pickAutoExchangeRate(rates, currencyCode, relevantDate, { baseCurrencyCode: "AED", bankRate });
          const given = resolveRateSnapshot(sqlite, { currencyCode, relevantDate, bankRate, draft: true, enforceVatPolicy: true, taxCodeIds: [taxCode(bankRate ? "out_of_scope" : kind)] });
          assert.deepEqual(
            [given.exchangeRateToBase, given.exchangeRateDate, given.exchangeRateSource],
            shown ? [shown.rateToBase, shown.rateDate, shown.source] : ["0", relevantDate, "Manual"],
            `${currencyCode} ${kind} ${relevantDate} ${JSON.stringify(rates)}`,
          );
          seen.add(shown?.id ?? (shown ? "fixed" : "none"));
        }
      }
    }
  }
  assert.deepEqual([...seen].sort(), ["fixed", "none", "r0", "r1", "r2", "r3", "r4"]);
  sqlite.close();
});

test("a typed rate is asked about when it is more than 2% from the last one", () => {
  const asked = (rate: string, last = "4.30") => farFromLastRate(rate, last);
  assert.deepEqual(["43.0", "0.43", "4.39", "4.21"].map((rate) => asked(rate)), [true, true, true, true]);
  // 2% itself is 4.386 and 4.214.
  assert.deepEqual(["4.31", "4.30", "4.3", "4.386", "4.214"].map((rate) => asked(rate)), [false, false, false, false, false]);
  assert.deepEqual([asked("3.68", "3.6725"), asked("0.02460", "0.0245"), asked("0.0251", "0.0245")], [false, false, true]);
  // Nothing to compare, or no number: the form says that by itself.
  assert.deepEqual([asked("4.3", "0"), asked(""), asked("4,3"), asked("-4.3")], [false, false, false, false]);
});

test("resolveRateSnapshot auto-resolves backend rates when rate inputs are omitted the Central Bank first with VAT", () => {
  const sqlite = new Database(":memory:");
  migrateBusinessDatabase(sqlite, "fx-auto-test");
  setOtherCurrencies(sqlite);
  const now = new Date().toISOString();

  // Seed VAT settings (vat_registered = 1), standard VAT tax code, and exchange rates
  sqlite
    .prepare("UPDATE business_tax_settings SET vat_registered = 1, default_supply_emirate = 'dubai', updated_at = ? WHERE id = 'default'")
    .run(now);
  const stdTax = sqlite
    .prepare("SELECT id FROM tax_codes WHERE vat_category = 'standard' LIMIT 1")
    .get() as { id: string };
  const oosTax = sqlite
    .prepare("SELECT id FROM tax_codes WHERE vat_category = 'out_of_scope' LIMIT 1")
    .get() as { id: string };

  sqlite
    .prepare("INSERT INTO exchange_rates (id, currency_code, rate_date, rate_to_base, source, source_reference, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)")
    .run("fx-manual", "USD", "2026-08-26", "3.671000", "Manual", "Manual", now);
  sqlite
    .prepare("INSERT INTO exchange_rates (id, currency_code, rate_date, rate_to_base, source, source_reference, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)")
    .run("fx-cbuae", "USD", "2026-08-27", "3.672500", "CBUAE", "CBUAE", now);

  // 1. VAT-relevant foreign invoice with omitted snapshot resolves exact-date CBUAE automatically
  const vatAuto = resolveRateSnapshot(sqlite, {
    currencyCode: "USD",
    relevantDate: "2026-08-27",
    taxCodeIds: [stdTax.id],
    enforceVatPolicy: true,
  });
  assert.equal(vatAuto.exchangeRateToBase, "3.672500");
  assert.equal(vatAuto.exchangeRateSource, "CBUAE");
  assert.equal(vatAuto.exchangeRateDate, "2026-08-27");

  // 2. With VAT and no rate of the Central Bank up to that date, the dollar's fixed one counts
  const vat = { currencyCode: "USD", taxCodeIds: [stdTax.id], enforceVatPolicy: true };
  assert.equal(resolveRateSnapshot(sqlite, { ...vat, relevantDate: "2026-08-26" }).exchangeRateToBase, "3.6725");
  // Later the last published one, with its own date
  assert.deepEqual([resolveRateSnapshot(sqlite, { ...vat, relevantDate: "2026-08-30" })].map((rate) => [rate.exchangeRateToBase, rate.exchangeRateDate]), [["3.672500", "2026-08-27"]]);

  // 3. The same without VAT: the fixed one before one by hand, as the form shows it
  const nonVatAuto = resolveRateSnapshot(sqlite, {
    currencyCode: "USD",
    relevantDate: "2026-08-26",
    taxCodeIds: [oosTax.id],
    enforceVatPolicy: true,
  });
  assert.equal(nonVatAuto.exchangeRateToBase, "3.6725");
  assert.equal(nonVatAuto.exchangeRateSource, "CBUAE");
  assert.equal(nonVatAuto.exchangeRateDate, "2026-08-26");

  // 4. The rate a document has stays; a newer one of the Central Bank replaces it
  const own = { ...vat, exchangeRateToBase: "3.671000", exchangeRateDate: "2026-08-26", exchangeRateSource: "Manual" };
  assert.equal(resolveRateSnapshot(sqlite, { ...own, relevantDate: "2026-08-26" }).exchangeRateToBase, "3.671000");
  assert.equal(resolveRateSnapshot(sqlite, { ...own, relevantDate: "2026-08-28" }).exchangeRateToBase, "3.672500");

  sqlite.close();
});
