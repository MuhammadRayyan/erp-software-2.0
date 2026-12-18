import test from "node:test";
import assert from "node:assert/strict";
import { moveBesideShown, moveItem, sameOrder } from "../../src/components/reorder-list-model";
import { moveColumn } from "../../src/components/column-chooser-model";

test("moveItem moves one id and clamps the target", () => {
  assert.deepEqual(moveItem(["a", "b", "c", "d"], "d", 1), ["a", "d", "b", "c"]);
  assert.deepEqual(moveItem(["a", "b", "c"], "a", 2), ["b", "c", "a"]);
  assert.deepEqual(moveItem(["a", "b", "c"], "b", -5), ["b", "a", "c"]);
  assert.deepEqual(moveItem(["a", "b", "c"], "b", 99), ["a", "c", "b"]);
  // Unknown id: a copy, unchanged.
  const order = ["a", "b"];
  const moved = moveItem(order, "z", 0);
  assert.deepEqual(moved, order);
  assert.notEqual(moved, order);
  assert.deepEqual(moveItem([], "a", 0), []);
});

test("the column chooser moves columns with the same helper", () => {
  assert.equal(moveColumn, moveItem);
});

test("moveBesideShown swaps with the neighbour when every row is shown", () => {
  assert.deepEqual(moveBesideShown(["a", "b", "c"], "b", "up"), ["b", "a", "c"]);
  assert.deepEqual(moveBesideShown(["a", "b", "c"], "b", "down"), ["a", "c", "b"]);
  assert.equal(moveBesideShown(["a", "b", "c"], "a", "up"), null);
  assert.equal(moveBesideShown(["a", "b", "c"], "c", "down"), null);
  assert.equal(moveBesideShown(["a"], "a", "down"), null);
  assert.equal(moveBesideShown(["a", "b"], "z", "up"), null);
});

test("moveBesideShown jumps hidden rows and keeps them in the order", () => {
  // b and c hidden (zero balances): a moves past d, the next row the user sees.
  const shown = new Set(["a", "d", "e"]);
  assert.deepEqual(moveBesideShown(["a", "b", "c", "d", "e"], "a", "down", shown), ["b", "c", "d", "a", "e"]);
  assert.deepEqual(moveBesideShown(["a", "b", "c", "d", "e"], "d", "up", shown), ["d", "a", "b", "c", "e"]);
  // Only hidden rows beyond: nothing to move past.
  assert.equal(moveBesideShown(["a", "b", "c"], "a", "down", new Set(["a"])), null);
  assert.equal(moveBesideShown(["b", "a"], "a", "up", new Set(["a"])), null);
  // A hidden row itself can still be moved relative to shown ones.
  assert.deepEqual(moveBesideShown(["a", "b", "c"], "b", "down", new Set(["a", "c"])), ["a", "c", "b"]);
});

test("sameOrder compares ids and places", () => {
  assert.equal(sameOrder([], []), true);
  assert.equal(sameOrder(["a", "b"], ["a", "b"]), true);
  assert.equal(sameOrder(["a", "b"], ["b", "a"]), false);
  assert.equal(sameOrder(["a"], ["a", "b"]), false);
});
