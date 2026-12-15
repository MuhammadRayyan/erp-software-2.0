import test from "node:test";
import assert from "node:assert/strict";
import {
  chooserLayoutFor,
  columnIdOf,
  isDefaultColumnLayout,
  mergeSavedOrder,
  moveColumn,
  parseSavedColumnChoices,
  resolveColumnOrder,
  resolveColumnVisibility,
  savedOrderOf,
} from "../../src/components/column-chooser-model";
import { decodeColumnSnapshots } from "../../src/modules/preferences/snapshot-codec";

const columns = [
  { id: "select", header: () => null, enableHiding: false },
  { id: "order_number", accessorKey: "number", header: "Order", enableHiding: false },
  { id: "customer_name", accessorKey: "partyName", header: "Customer" },
  { accessorKey: "date", header: "Date" },
  { id: "total_minor", accessorKey: "totalMinor", header: "Total", meta: { numeric: true } },
  { id: "invoicing_status", accessorKey: "invoicingStatus", header: "Invoicing" },
  { accessorKey: "nested.value", header: () => "x", meta: { label: "Nested", defaultHidden: true } },
  { id: "actions", header: () => null, enableHiding: false },
];

test("chooser entries come from the column definitions", () => {
  const layout = chooserLayoutFor(columns);
  assert.deepEqual(layout.leading, ["select"]);
  assert.deepEqual(layout.trailing, ["actions"]);
  assert.deepEqual(
    layout.entries.map((entry) => [entry.id, entry.label, entry.locked, entry.defaultVisible]),
    [
      ["order_number", "Order", true, true],
      ["customer_name", "Customer", false, true],
      ["date", "Date", false, true],
      ["total_minor", "Total", false, true],
      // A column added to the table (like the sales order "Invoicing" column) is listed without any other change.
      ["invoicing_status", "Invoicing", false, true],
      ["nested_value", "Nested", false, false],
    ],
  );
});

test("column ids follow TanStack's rule", () => {
  assert.equal(columnIdOf({ id: "a", accessorKey: "b" }), "a");
  assert.equal(columnIdOf({ accessorKey: "a.b" }), "a_b");
  assert.equal(columnIdOf({ header: "Text" }), "Text");
  assert.equal(columnIdOf({ header: () => null }), undefined);
});

test("utility columns can opt out with meta.chooser = false", () => {
  const layout = chooserLayoutFor([
    { id: "number", header: "No.", enableHiding: false },
    { id: "review", header: "Review", enableHiding: false, meta: { chooser: false } },
  ]);
  assert.deepEqual(layout.entries.map((entry) => entry.id), ["number"]);
  assert.deepEqual(layout.trailing, ["review"]);
});

test("visibility: saved choices over defaults, locked columns always shown", () => {
  const { entries } = chooserLayoutFor(columns);
  const visibility = resolveColumnVisibility(entries, { order_number: false, date: false, nested_value: true, gone: false });
  assert.equal(visibility.order_number, true);
  assert.equal(visibility.date, false);
  assert.equal(visibility.nested_value, true);
  assert.equal(visibility.customer_name, true);
  assert.equal("gone" in visibility, false);
});

test("order: saved order applies, new columns slot in after their default neighbour", () => {
  const defaults = ["number", "customer", "date", "total", "status", "invoicing"];
  assert.deepEqual(resolveColumnOrder(defaults, undefined), defaults);
  // Saved before "invoicing" existed: it lands after "status", where it is meant to be.
  assert.deepEqual(resolveColumnOrder(defaults, ["number", "total", "customer", "date", "status"]), ["number", "total", "customer", "date", "status", "invoicing"]);
  // The order lists' "Invoiced" amount follows the total wherever the user moved it, and shows (no saved choice).
  const orderList = ["order_number", "customer_name", "date", "total_minor", "invoiced_minor", "documentStatus", "invoicing_status"];
  assert.deepEqual(
    resolveColumnOrder(orderList, ["order_number", "documentStatus", "invoicing_status", "customer_name", "date", "total_minor"]),
    ["order_number", "documentStatus", "invoicing_status", "customer_name", "date", "total_minor", "invoiced_minor"],
  );
  const savedBefore = { date: false, $order: ["order_number", "total_minor"] };
  assert.equal(resolveColumnVisibility(chooserLayoutFor([{ id: "invoiced_minor", header: "Invoiced" }]).entries, savedBefore).invoiced_minor, true);
  // Unknown and duplicate ids are ignored; a new first column goes first.
  assert.deepEqual(resolveColumnOrder(["a", "b", "c"], ["c", "x", "c", "b"]), ["a", "c", "b"]);
});

test("saving an order keeps ids this table does not show right now", () => {
  assert.deepEqual(mergeSavedOrder(["a", "cf_1", "b", "c"], ["b", "a", "c"]), ["b", "a", "cf_1", "c"]);
  assert.deepEqual(mergeSavedOrder(["cf_0", "a", "b"], ["b", "a"]), ["cf_0", "b", "a"]);
  assert.deepEqual(mergeSavedOrder(undefined, ["b", "a"]), ["b", "a"]);
});

test("moveColumn clamps and returns a new array", () => {
  const order = ["a", "b", "c"];
  assert.deepEqual(moveColumn(order, "a", 2), ["b", "c", "a"]);
  assert.deepEqual(moveColumn(order, "c", -5), ["c", "a", "b"]);
  assert.deepEqual(moveColumn(order, "x", 1), order);
  assert.deepEqual(order, ["a", "b", "c"]);
});

test("isDefaultColumnLayout detects anything to reset", () => {
  const { entries } = chooserLayoutFor(columns);
  const ids = entries.map((entry) => entry.id);
  const defaults = resolveColumnVisibility(entries, {});
  assert.equal(isDefaultColumnLayout(entries, defaults, ids), true);
  assert.equal(isDefaultColumnLayout(entries, { ...defaults, date: false }, ids), false);
  assert.equal(isDefaultColumnLayout(entries, defaults, moveColumn(ids, "date", 1)), false);
});

test("saved choices parse old visibility maps and the new order key", () => {
  assert.deepEqual(parseSavedColumnChoices({ expected_date: false, total_minor: true }), { expected_date: false, total_minor: true });
  assert.deepEqual(parseSavedColumnChoices({ date: false, $order: ["b", 3, "a"], junk: "x" }), { date: false, $order: ["b", "a"] });
  assert.equal(parseSavedColumnChoices([true]), undefined);
  assert.equal(parseSavedColumnChoices(null), undefined);
  assert.deepEqual(savedOrderOf({ $order: ["a"] }), ["a"]);
  assert.equal(savedOrderOf({ a: true }), undefined);
});

test("decodeColumnSnapshots keeps old maps working and reads the order", () => {
  const decoded = decodeColumnSnapshots({
    "cols.sales-orders": JSON.stringify({ expected_date: false, $order: ["order_number", "total_minor"] }),
    "cols.customers": JSON.stringify({ email: false }),
    "cols.broken": "{not json",
    "cols.array": "[1,2]",
    "business.pinned": "[]",
  });
  assert.deepEqual(decoded, {
    "sales-orders": { expected_date: false, $order: ["order_number", "total_minor"] },
    customers: { email: false },
  });
});
