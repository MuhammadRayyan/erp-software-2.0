import assert from "node:assert/strict";
import test from "node:test";
import { periodPresets } from "../../src/lib/period-presets";

const of = (today: string) => Object.fromEntries(periodPresets(today).map(({ label, from, to }) => [label, `${from}..${to}`]));

test("whole periods around a day in the middle of the year", () => {
  assert.deepEqual(of("2026-05-17"), {
    "This month": "2026-05-01..2026-05-31",
    "Last month": "2026-04-01..2026-04-30",
    "This quarter": "2026-04-01..2026-06-30",
    "Last quarter": "2026-01-01..2026-03-31",
    "This year": "2026-01-01..2026-12-31",
    "Last year": "2025-01-01..2025-12-31",
  });
});

test("January looks back into the year before; February of a leap year has 29 days", () => {
  const january = of("2028-01-31");
  assert.equal(january["Last month"], "2027-12-01..2027-12-31");
  assert.equal(january["Last quarter"], "2027-10-01..2027-12-31");
  assert.equal(of("2028-02-29")["This month"], "2028-02-01..2028-02-29");
});

test("until today: the current periods end today, the earlier ones stay whole", () => {
  const until = Object.fromEntries(periodPresets("2026-05-17", { untilToday: true }).map(({ label, from, to }) => [label, `${from}..${to}`]));
  assert.deepEqual(until, {
    "This month": "2026-05-01..2026-05-17",
    "Last month": "2026-04-01..2026-04-30",
    "This quarter": "2026-04-01..2026-05-17",
    "Last quarter": "2026-01-01..2026-03-31",
    "This year": "2026-01-01..2026-05-17",
    "Last year": "2025-01-01..2025-12-31",
  });
});
