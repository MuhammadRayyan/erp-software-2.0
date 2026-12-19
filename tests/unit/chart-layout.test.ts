import assert from "node:assert/strict";
import test from "node:test";
import {
  arrangeByGroups,
  defaultGroupIdForSubtype,
  defaultSubtypeOfSection,
  placementSubtypeOfGroup,
  sectionOfAccount,
  seededAccountGroups,
  sortByChart,
  sortGroups,
  typeOfSection,
  type ChartGroup,
} from "../../src/modules/accounting/chart-layout";

const groups: ChartGroup[] = seededAccountGroups.map(({ id, name, section, sortOrder }) => ({ id, name, section, sortOrder }));
const row = (id: string, name: string, type: string, subtype: string, groupId: string | null = null, sortOrder = 0) =>
  ({ id, name, type, subtype, groupId, sortOrder });

test("an account's section is its type, except cost-of-sales expenses", () => {
  assert.equal(sectionOfAccount({ type: "expense", subtype: "cost_of_sales" }), "cost_of_sales");
  assert.equal(sectionOfAccount({ type: "expense", subtype: "operating_expense" }), "expense");
  assert.equal(sectionOfAccount({ type: "income", subtype: "cost_of_sales" }), "income", "only an expense can be cost of sales");
  assert.equal(sectionOfAccount({ type: "asset", subtype: "bank" }), "asset");
  assert.equal(typeOfSection("cost_of_sales"), "expense");
  assert.equal(typeOfSection("equity"), "equity");
  assert.equal(defaultSubtypeOfSection("cost_of_sales"), "cost_of_sales");
  assert.equal(defaultSubtypeOfSection("liability"), "current_liability");
});

test("every subtype starts in its seeded group; unknown subtypes fall back by type", () => {
  assert.equal(defaultGroupIdForSubtype("bank", "asset"), "grp-bank-cash");
  assert.equal(defaultGroupIdForSubtype("cash", "asset"), "grp-bank-cash");
  assert.equal(defaultGroupIdForSubtype("tax_payable", "liability"), "grp-tax-payable");
  assert.equal(defaultGroupIdForSubtype("cost_of_sales", "expense"), "grp-cost-of-sales");
  assert.equal(defaultGroupIdForSubtype("operating_revenue", "income"), "grp-sales");
  assert.equal(defaultGroupIdForSubtype("equity_capital", "equity"), "grp-equity");
  assert.equal(defaultGroupIdForSubtype("whatever", "liability"), "grp-current-liabilities");
  assert.equal(defaultGroupIdForSubtype("whatever", "nonsense"), "grp-current-assets");
});

test("only heading groups give their subtype to accounts moved in", () => {
  assert.equal(placementSubtypeOfGroup("grp-fixed-assets"), "fixed_asset");
  assert.equal(placementSubtypeOfGroup("grp-other-income"), "other_income");
  assert.equal(placementSubtypeOfGroup("grp-cost-of-sales"), "cost_of_sales");
  assert.equal(placementSubtypeOfGroup("grp-other-expenses"), "other_expense");
  for (const working of ["grp-bank-cash", "grp-accounts-receivable", "grp-accounts-payable", "grp-tax-payable"]) {
    assert.equal(placementSubtypeOfGroup(working), null, working);
  }
  assert.equal(placementSubtypeOfGroup("a-users-own-group"), null);
});

test("groups sort by section, then order, then name", () => {
  const mixed: ChartGroup[] = [
    { id: "x", name: "vehicles", section: "asset", sortOrder: 30 },
    { id: "y", name: "Buildings", section: "asset", sortOrder: 30 },
    { id: "z", name: "Rent", section: "expense", sortOrder: 1 },
    { id: "w", name: "Loans", section: "liability", sortOrder: 99 },
  ];
  assert.deepEqual(sortGroups(mixed).map((group) => group.id), ["y", "x", "w", "z"]);
});

test("rows arrange under their groups with a trailing Other for missing, dangling and wrong-section groups", () => {
  const rows = [
    row("a2", "zeta bank", "asset", "bank", "grp-bank-cash", 2),
    row("a1", "Alpha bank", "asset", "bank", "grp-bank-cash", 1),
    row("a3", "Same position b", "asset", "current_asset", "grp-current-assets", 0),
    row("a4", "same position a", "asset", "current_asset", "grp-current-assets", 0),
    row("a5", "No group", "asset", "current_asset", null),
    row("a6", "Gone group", "asset", "current_asset", "deleted-group"),
    row("a7", "Wrong section", "asset", "current_asset", "grp-sales"),
    row("c1", "Purchases", "expense", "cost_of_sales", "grp-cost-of-sales", 1),
    row("e1", "Rent", "expense", "operating_expense", "grp-operating-expenses", 1),
  ];
  const arranged = arrangeByGroups(rows, groups);
  const assets = arranged.filter((group) => group.section === "asset");
  assert.deepEqual(assets.map((group) => [group.id, group.rows.map((entry) => entry.id)]), [
    ["grp-bank-cash", ["a1", "a2"]],
    ["grp-accounts-receivable", []],
    ["grp-current-assets", ["a4", "a3"]],
    ["grp-fixed-assets", []],
    [null, ["a6", "a5", "a7"]],
  ]);
  assert.equal(assets.at(-1)!.name, "Other");
  assert.deepEqual(arranged.map((group) => group.section).filter((section, index, list) => list.indexOf(section) === index),
    ["asset", "liability", "equity", "income", "cost_of_sales", "expense"]);
  const withoutEmpty = arrangeByGroups(rows, groups, undefined, { includeEmpty: false });
  assert.ok(withoutEmpty.every((group) => group.rows.length > 0));
  assert.deepEqual(sortByChart(rows, groups).map((entry) => entry.id), ["a1", "a2", "a4", "a3", "a6", "a5", "a7", "c1", "e1"]);
});

test("membership overrides the rows' own placement (report lines carry none)", () => {
  const lines = [
    { id: "x", name: "Fuel", type: "expense", subtype: "operating_expense" },
    { id: "y", name: "Advertising", type: "expense", subtype: "operating_expense" },
  ];
  const membership = new Map([["x", { groupId: "grp-other-expenses", sortOrder: 1 }], ["y", { groupId: "grp-operating-expenses", sortOrder: 5 }]]);
  const arranged = arrangeByGroups(lines, groups, membership, { includeEmpty: false });
  assert.deepEqual(arranged.map((group) => [group.id, group.rows.map((entry) => entry.id)]), [["grp-operating-expenses", ["y"]], ["grp-other-expenses", ["x"]]]);
  assert.deepEqual(arrangeByGroups([], groups, undefined, { includeEmpty: false }), [], "nothing to arrange");
});
