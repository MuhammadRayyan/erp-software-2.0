import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { formatMoney, formatDate, minorToDecimalString } from "../../src/core/format";

test("Table alignment classes and money formatting", async (t) => {
  const rootDir = process.cwd();

  await t.test("1. globals.css contains high-specificity table alignment & wrap classes", () => {
    const cssContent = fs.readFileSync(path.join(rootDir, "src/app/globals.css"), "utf-8");
    
    assert.ok(
      cssContent.includes(".data-table th.col-numeric"),
      "globals.css must define .data-table th.col-numeric to guarantee right alignment over th default"
    );
    assert.ok(
      cssContent.includes(".data-table td.col-numeric"),
      "globals.css must define .data-table td.col-numeric"
    );
    assert.ok(
      cssContent.includes(".data-table th.col-wrap"),
      "globals.css must define .data-table th.col-wrap"
    );
    assert.ok(
      cssContent.includes(".data-table td.col-wrap"),
      "globals.css must define .data-table td.col-wrap"
    );
  });

  await t.test("2. Currency formatting behaves correctly across multi-currency business profiles", () => {
    // AED (default)
    assert.equal(formatMoney(1050000, "AED"), "AED\u00a010,500.00");
    assert.equal(minorToDecimalString(1050000, "AED"), "10500.00");

    // USD
    assert.equal(formatMoney(250050, "USD"), "USD\u00a02,500.50");
    assert.equal(minorToDecimalString(250050, "USD"), "2500.50");

    // EUR
    assert.equal(formatMoney(340000, "EUR"), "EUR\u00a03,400.00");

    // Zero amounts
    assert.equal(formatMoney(0, "AED"), "AED\u00a00.00");
    assert.equal(formatMoney(0, "USD"), "USD\u00a00.00");

    // Date formatting helper
    assert.equal(formatDate("2026-04-01"), "01 Apr 2026");
    assert.equal(formatDate(""), "—");
    assert.equal(formatDate(null), "—");
    assert.equal(formatDate(undefined), "—");
  });
});
