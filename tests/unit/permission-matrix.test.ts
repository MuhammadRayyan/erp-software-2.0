import test from "node:test";
import assert from "node:assert/strict";
import { getEmptyCapabilities, hasPermission, moduleKeys, parseCapabilities, type ModuleKey } from "@/core/permissions/module-access";
import {
  allState,
  columnActions,
  columnState,
  extraActions,
  groupModules,
  isColumnOn,
  isExtraOn,
  normalizeRow,
  rowState,
  setAll,
  setColumn,
  setColumnForAll,
  setExtra,
  setRow,
} from "@/modules/permissions/permission-matrix";

test("columns map to each module's own actions; Post covers post and approve", () => {
  assert.deepEqual(columnActions("sales", "approve"), ["post", "approve"]);
  assert.deepEqual(columnActions("banking", "approve"), ["post"]);
  assert.deepEqual(columnActions("projects", "approve"), []);
  assert.deepEqual(columnActions("reports", "delete"), []);
  assert.deepEqual(columnActions("settings", "edit"), ["edit"]);
  assert.deepEqual(extraActions("einvoicing"), ["submit", "configure"]);
  assert.deepEqual(extraActions("sales"), []);
});

test("ticking Post sets whichever of post/approve the module defines; unticking clears both", () => {
  assert.deepEqual(setColumn("sales", [], "approve", true), ["view", "post", "approve"]);
  assert.deepEqual(setColumn("banking", ["view"], "approve", true), ["view", "post"]);
  assert.deepEqual(setColumn("sales", ["view", "post"], "approve", false), ["view"]);
  assert.deepEqual(setColumn("sales", ["view", "post", "approve", "export"], "approve", false), ["view", "export"]);
  // Either one alone already grants the right on the server, so the box shows ticked.
  assert.equal(isColumnOn("sales", ["view", "approve"], "approve"), true);
  assert.equal(hasPermission({ ...getEmptyCapabilities(), sales: ["view", "approve"] }, "sales", "post"), true);
});

test("any right ticks View; unticking View clears the whole row", () => {
  assert.deepEqual(setColumn("purchases", [], "delete", true), ["view", "delete"]);
  assert.deepEqual(setColumn("purchases", ["view", "create", "export"], "view", false), []);
  assert.deepEqual(setColumn("purchases", ["view", "create"], "create", false), ["view"]);
  assert.deepEqual(setExtra("einvoicing", [], "submit", true), ["view", "submit"]);
  assert.deepEqual(setExtra("einvoicing", ["view", "submit", "configure"], "configure", false), ["view", "submit"]);
  assert.deepEqual(setColumn("einvoicing", ["view", "submit", "configure"], "view", false), []);
});

test("a column or extra the module lacks changes nothing", () => {
  assert.deepEqual(setColumn("reports", ["view"], "delete", true), ["view"]);
  assert.deepEqual(setExtra("sales", ["view"], "submit", true), ["view"]);
  assert.equal(isColumnOn("reports", ["view", "export"], "delete"), false);
});

test("normalizeRow: wildcards, aliases, unknown actions, missing View, order", () => {
  assert.deepEqual(normalizeRow("banking", ["*"]), ["view", "create", "edit", "delete", "post", "export"]);
  assert.deepEqual(normalizeRow("reports", ["all"]), ["view", "export"]);
  // Banking only defines post; a stored approve means post.
  assert.deepEqual(normalizeRow("banking", ["approve"]), ["view", "post"]);
  assert.deepEqual(normalizeRow("projects", ["approve", "bogus"]), []);
  assert.deepEqual(normalizeRow("sales", ["export", "create"]), ["view", "create", "export"]);
  assert.deepEqual(normalizeRow("sales", undefined), []);
  assert.deepEqual(normalizeRow("sales", []), []);
});

test("Full access per row: ticked, part-ticked, empty; includes e-invoicing's extra actions", () => {
  assert.equal(rowState("reports", ["view", "export"]), true);
  assert.equal(rowState("reports", ["view"]), "indeterminate");
  assert.equal(rowState("reports", []), false);
  assert.equal(rowState("reports", undefined), false);
  // The action post alone counts as the Post column on sales.
  assert.equal(rowState("sales", ["view", "create", "edit", "delete", "post", "export"]), true);
  assert.equal(rowState("einvoicing", ["view"]), "indeterminate");
  assert.equal(rowState("einvoicing", ["view", "submit", "configure"]), true);
  assert.deepEqual(setRow("einvoicing", true), ["view", "submit", "configure"]);
  assert.deepEqual(setRow("sales", false), []);
});

test("column headers fill and clear only the rows that have the column", () => {
  const modules: ModuleKey[] = ["sales", "projects", "reports", "einvoicing"];
  const empty = getEmptyCapabilities();
  assert.equal(columnState(empty, modules, "delete"), false);
  assert.equal(columnState(empty, ["reports", "einvoicing"], "delete"), null);

  const withDelete = setColumnForAll(empty, modules, "delete", true);
  assert.deepEqual(withDelete.sales, ["view", "delete"]);
  assert.deepEqual(withDelete.projects, ["view", "delete"]);
  assert.deepEqual(withDelete.reports, []);
  assert.deepEqual(withDelete.einvoicing, []);
  assert.equal(columnState(withDelete, modules, "delete"), true);
  assert.equal(columnState(withDelete, modules, "view"), "indeterminate");

  const approve = setColumnForAll(empty, modules, "approve", true);
  assert.deepEqual(approve.sales, ["view", "post", "approve"]);
  assert.deepEqual(approve.projects, []);

  const noView = setColumnForAll(withDelete, modules, "view", false);
  for (const m of modules) assert.deepEqual(noView[m], []);

  // Modules outside the table are left alone.
  const outside = { ...empty, payroll: ["view"] };
  assert.deepEqual(setColumnForAll(outside, modules, "view", true).payroll, ["view"]);
});

test("Full access header covers every right of every shown module", () => {
  const modules: ModuleKey[] = ["sales", "einvoicing"];
  const all = setAll(getEmptyCapabilities(), modules, true);
  assert.equal(allState(all, modules), true);
  assert.deepEqual(all.einvoicing, ["view", "submit", "configure"]);
  assert.deepEqual(all.purchases, []);
  assert.equal(allState({ ...all, einvoicing: setExtra("einvoicing", all.einvoicing, "configure", false) }, modules), "indeterminate");
  assert.equal(allState(setAll(all, modules, false), modules), false);
});

test("legacy string[] permissions open as full rows in the table", () => {
  const caps = parseCapabilities("standard", JSON.stringify(["sales", "einvoicing"]));
  assert.equal(rowState("sales", caps.sales), true);
  assert.equal(rowState("einvoicing", caps.einvoicing), true);
  assert.equal(rowState("purchases", caps.purchases), false);
});

test("what the table saves parses back to the same rights on the server", () => {
  let caps = getEmptyCapabilities();
  caps = { ...caps, sales: setColumn("sales", caps.sales, "approve", true) };
  caps = { ...caps, einvoicing: setExtra("einvoicing", caps.einvoicing, "submit", true) };
  const parsed = parseCapabilities("standard", JSON.stringify(caps));
  assert.equal(hasPermission(parsed, "sales", "approve"), true);
  assert.equal(hasPermission(parsed, "sales", "post"), true);
  assert.equal(hasPermission(parsed, "sales", "create"), false);
  assert.equal(hasPermission(parsed, "einvoicing", "submit"), true);
  assert.equal(hasPermission(parsed, "einvoicing", "configure"), false);
  assert.equal(isExtraOn("einvoicing", parsed.einvoicing, "submit"), true);
});

test("groups follow the agreed headings and drop empty ones", () => {
  assert.deepEqual(groupModules([...moduleKeys]).map((g) => g.label), [
    "Selling",
    "Buying",
    "Money",
    "Stock and projects",
    "Accounting and reports",
    "People",
    "Administration",
  ]);
  assert.deepEqual(groupModules([...moduleKeys]).flatMap((g) => g.modules).sort(), [...moduleKeys].sort());
  assert.deepEqual(groupModules(["settings", "reports"]), [
    { label: "Accounting and reports", modules: ["reports"] },
    { label: "Administration", modules: ["settings"] },
  ]);
  assert.deepEqual(groupModules([]), []);
});
