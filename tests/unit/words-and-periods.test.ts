import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import test from "node:test";
import { primaryNav } from "../../src/components/app-shell/nav-items";
import { normalizeNavGroups, resolveNavGroups } from "../../src/components/app-shell/nav-customization";
import { scoreCommandItem } from "../../src/components/command-palette";
import { rightsToOpen } from "../../src/core/permissions/module-access";
import { hasWords } from "../../src/lib/has-words";
import { ALL_DATES, periodPresets, periodToStore, storedPeriod } from "../../src/lib/period-presets";
import { statusLabel } from "../../src/lib/status-label";
import { journalListQuery } from "../../src/modules/accounting/journal-source";
import { documentWatermark } from "../../src/modules/document-templates/document-watermark";
import { REPORT_GROUPS } from "../../src/modules/reports/report-list";

test("a stored status keeps its name; people read Cancelled and Issued", () => {
  assert.deepEqual(["void", "cancelled", "sent", "active", "issued", "superseded"].map(statusLabel), ["Cancelled", "Cancelled", "Issued", "Issued", "Issued", "Replaced"]);
  assert.deepEqual(["void", "cancelled"].map((status) => documentWatermark(status, null)), ["CANCELLED", "CANCELLED"]);
});

test("reports open on this financial year up to today, and on what was chosen last", () => {
  assert.deepEqual(storedPeriod(undefined, "2026-12-20", 1), { from: "2026-01-01", to: "2026-12-20" });
  assert.deepEqual(storedPeriod(undefined, "2026-02-10", 4), { from: "2025-04-01", to: "2026-02-10" }, "a year that starts in April");
  assert.deepEqual(storedPeriod("nonsense", "2026-12-20", 1), { from: "2026-01-01", to: "2026-12-20" });
  // By its name: chosen in November, it is December in December.
  assert.equal(periodToStore({ from: "2026-11-01", to: "2026-11-20", label: "This month" }), "This month");
  assert.deepEqual(storedPeriod("This month", "2026-12-20", 1), { from: "2026-12-01", to: "2026-12-20" });
  assert.deepEqual(storedPeriod("Last month", "2026-12-20", 1), { from: "2026-11-01", to: "2026-11-30" });
  for (const typed of [{ from: "2026-03-05", to: "2026-04-01" }, { from: "", to: "2026-04-01" }, { from: "2026-03-05", to: "" }, { from: "", to: "" }]) {
    assert.deepEqual(storedPeriod(periodToStore(typed), "2026-12-20", 1), typed);
  }
  assert.equal(periodToStore({ from: "", to: "" }), ALL_DATES);
});

test("in January this month and this year are the same days: the name tells which was chosen", () => {
  const stored = periodToStore({ from: "2026-01-01", to: "2026-01-05", label: "This year" });
  assert.deepEqual(storedPeriod(stored, "2026-02-10", 1), { from: "2026-01-01", to: "2026-02-10" });
  assert.ok(periodPresets("2026-01-05", { untilToday: true }).filter(({ from, to }) => from === "2026-01-01" && to === "2026-01-05").length > 1);
});

test("the journal lists one's own entries unless all or one source is asked for", () => {
  assert.deepEqual(["", "all", "receipt"].map((type) => journalListQuery({ type, q: "x" })), [{ type: "manual_journal", q: "x" }, { type: "", q: "x" }, { type: "receipt", q: "x" }]);
});

test("words match from their beginning, whatever stands between them", () => {
  assert.ok(hasWords("Currencies exchange rate fx", "rate"));
  assert.ok(!hasWords("Contact & address corporate emirate", "rate"));
  assert.ok(hasWords("E-invoicing e-invoice peppol", "e-invoicing"));
  assert.ok(hasWords("close the month year", "month close"));
  assert.ok(hasWords("Profit & loss", "profit & loss"));
  assert.equal(scoreCommandItem({ label: "Business details", keywords: "corporate emirate", onSelect() {} }, "rate"), 0);
});

test("every report stands once in the four groups, has its page, and is found by the accountant's name", () => {
  const reports = REPORT_GROUPS.flatMap((group) => group.reports);
  assert.equal(REPORT_GROUPS.length, 4);
  assert.equal(new Set(reports.map(({ path }) => path)).size, reports.length);
  for (const { path } of reports) {
    assert.ok(existsSync(`src/app/b/[businessId]${path}/page.tsx`), path);
    assert.ok(rightsToOpen(`/b/x${path}`)?.scopes.length, `${path} asks for a right`);
  }
  const found = (query: string) => reports.filter((report) => scoreCommandItem({ label: report.title, keywords: report.keywords, onSelect() {} }, query) > 0).map(({ title }) => title);
  assert.deepEqual(found("accounts receivable"), ["Customers who owe you"]);
  assert.deepEqual(found("accounts payable"), ["Suppliers to pay"]);
  assert.deepEqual(found("who owes me"), ["Customers who owe you"]);
});

test("a menu saved before the rename keeps its group for bank and cash, and the two tools are gone from it", () => {
  const saved = normalizeNavGroups([{ key: "accounts", items: ["/banking/pdcs", "/banking/accounts"] }, { key: "accounting", items: ["/accounting/journal", "/accounting/find-and-recode", "/accounting/fx-revaluation"] }]);
  const groups = resolveNavGroups(saved);
  const bank = groups.find((group) => group.key === "accounts")!;
  assert.equal(bank.label, "Bank & cash");
  assert.equal(bank.items[0].label, "Cheques");
  const paths = primaryNav.flatMap((group) => group.items.map(({ path }) => path));
  for (const tool of ["/accounting/find-and-recode", "/accounting/fx-revaluation"]) {
    assert.ok(!paths.includes(tool));
    assert.ok(!groups.some((group) => group.items.some(({ path }) => path === tool)));
  }
});
