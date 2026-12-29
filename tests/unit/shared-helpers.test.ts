import assert from "node:assert/strict";
import test from "node:test";
import { addDaysIso, isDateOnly, validIsoDate } from "../../src/core/dates";
import { minorToDecimalString } from "../../src/core/format";
import { clientIpFromHeaders } from "../../src/core/auth/client-ip";
import { minorToInput } from "../../src/modules/accounting/calculations/money";
import { minorToCurrencyInput } from "../../src/modules/currency/conversion";
import { actionErrorMessage } from "../../src/lib/action-result";

test("addDaysIso adds calendar days across month, year and leap boundaries", () => {
  assert.equal(addDaysIso("2026-12-08", 0), "2026-12-08");
  assert.equal(addDaysIso("2026-12-08", 30), "2027-01-07");
  assert.equal(addDaysIso("2028-02-28", 1), "2028-02-29");
  assert.equal(addDaysIso("2027-02-28", 1), "2027-03-01");
  assert.equal(addDaysIso("2026-03-01", -1), "2026-02-28");
});

test("addDaysIso does not depend on the process time zone", () => {
  const previous = process.env.TZ;
  try {
    for (const zone of ["America/Los_Angeles", "Asia/Dubai", "Pacific/Kiritimati", "UTC"]) {
      process.env.TZ = zone;
      assert.equal(addDaysIso("2026-11-01", 30), "2026-12-01", zone);
    }
  } finally {
    process.env.TZ = previous;
  }
});

test("addDaysIso rejects impossible dates", () => {
  assert.equal(isDateOnly("2026-02-30"), false);
  assert.throws(() => addDaysIso("2026-02-30", 1));
});

test("actionErrorMessage strips internal codes and falls back for non-errors", () => {
  assert.equal(actionErrorMessage(new Error("PERMISSION_DENIED: You cannot edit invoices."), "x"), "You cannot edit invoices.");
  assert.equal(actionErrorMessage(new Error("Plain message"), "x"), "Plain message");
  assert.equal(actionErrorMessage("boom", "Could not save."), "Could not save.");
});

test("actionErrorMessage hides network, JSON and framework errors", () => {
  assert.equal(actionErrorMessage(new SyntaxError("Unexpected token < in JSON at position 0"), "Could not save."), "Could not save.");
  assert.equal(
    actionErrorMessage(new Error("An error occurred in the Server Components render. The specific message is omitted in production builds."), "Could not save."),
    "Could not save.",
  );
  assert.equal(actionErrorMessage(new Error("SQLITE_CONSTRAINT: UNIQUE constraint failed: items.code"), "Could not save."), "Could not save.");
  assert.equal(actionErrorMessage(new Error(""), "Could not save."), "Could not save.");
});

test("a lost connection, an ended session and an update of the app are named, and the way out offered", async () => {
  const { saveAnswer } = await import("../../src/lib/action-result");
  const { SIGNED_OUT, SignedOutError, wayOutOf } = await import("../../src/lib/save-failure");
  for (const text of ["Failed to fetch", "NetworkError when attempting to fetch resource.", "Load failed"]) assert.match(actionErrorMessage(new TypeError(text), "x"), /^No connection\./);
  assert.equal(actionErrorMessage(new SignedOutError(), "x"), SIGNED_OUT);
  // Next.js hides the text of what an action throws, not its digest.
  assert.equal(actionErrorMessage(Object.assign(new Error("An error occurred in the Server Components render."), { digest: "ERP_SIGNED_OUT" }), "x"), SIGNED_OUT);
  assert.deepEqual(await saveAnswer(Promise.reject(new TypeError("Failed to fetch"))), { error: "No connection. What you typed is still here. Try again in a moment." });
  assert.deepEqual(await saveAnswer(Promise.resolve({ id: "1" })), { id: "1" });
  // The next page opening is no failure.
  await assert.rejects(saveAnswer(Promise.reject(Object.assign(new Error("NEXT_REDIRECT"), { digest: "NEXT_REDIRECT;replace;/x;307;" }))));
  assert.deepEqual([wayOutOf(SIGNED_OUT), wayOutOf("Huda changed this customer at 5:02 pm, after you opened it."), wayOutOf("Name is required.")], ["sign-in", "reload", null]);
});

test("minorToDecimalString keeps every fraction digit for 0, 2 and 3 minor units", () => {
  assert.equal(minorToDecimalString(0), "0.00");
  assert.equal(minorToDecimalString(1), "0.01");
  assert.equal(minorToDecimalString(100), "1.00");
  assert.equal(minorToDecimalString(123456), "1234.56");
  assert.equal(minorToDecimalString(1050, "AED", 2), "10.50");
  assert.equal(minorToDecimalString(1050, "KWD"), "1.050");
  assert.equal(minorToDecimalString(5, "BHD", 3), "0.005");
  assert.equal(minorToDecimalString(1050, "JPY"), "1050");
  assert.equal(minorToDecimalString(1050, "AED", 0), "1050");
});

test("minorToDecimalString handles negatives, negative zero and large amounts exactly", () => {
  assert.equal(minorToDecimalString(-1), "-0.01");
  assert.equal(minorToDecimalString(-12345), "-123.45");
  assert.equal(minorToDecimalString(-5, "KWD"), "-0.005");
  assert.equal(minorToDecimalString(-0), "0.00");
  assert.equal(minorToDecimalString(Number.MAX_SAFE_INTEGER, "KWD"), "9007199254740.991");
  assert.equal(minorToDecimalString(undefined), "0.00");
});

test("minor-unit input helpers delegate to minorToDecimalString", () => {
  for (const [minor, unit] of [[0, 2], [-150, 2], [123456, 3], [7, 0], [-1, 3]] as const) {
    assert.equal(minorToInput(minor, unit), minorToDecimalString(minor, undefined, unit));
    assert.equal(minorToCurrencyInput(minor, unit), minorToDecimalString(minor, undefined, unit));
  }
  assert.throws(() => minorToInput(1, 7));
  assert.throws(() => minorToCurrencyInput(1.5, 2));
});

test("validIsoDate returns only real YYYY-MM-DD dates", () => {
  assert.equal(validIsoDate("2026-12-08"), "2026-12-08");
  assert.equal(validIsoDate("2028-02-29"), "2028-02-29");
  assert.equal(validIsoDate("2026-02-30"), undefined);
  assert.equal(validIsoDate("2026-1-08"), undefined);
  assert.equal(validIsoDate(""), undefined);
  assert.equal(validIsoDate(null), undefined);
  assert.equal(validIsoDate(undefined), undefined);
});

test("clientIpFromHeaders prefers the proxy-appended forwarded entry", () => {
  assert.equal(clientIpFromHeaders(new Headers({ "x-forwarded-for": "1.1.1.1, 2.2.2.2" })), "2.2.2.2");
  assert.equal(clientIpFromHeaders(new Headers({ "x-forwarded-for": " , ", "x-real-ip": " 3.3.3.3 " })), "3.3.3.3");
  assert.equal(clientIpFromHeaders(new Headers()), "unknown");
});

test("actionErrorMessage keeps user-facing messages that merely mention SQLite files", () => {
  assert.equal(
    actionErrorMessage(new Error("Backup must contain manifest.json and business.sqlite"), "Could not import."),
    "Backup must contain manifest.json and business.sqlite",
  );
  assert.equal(actionErrorMessage(new Error("Invalid database format: missing SQLite header."), "x"), "Invalid database format: missing SQLite header.");
  assert.equal(actionErrorMessage(new Error("SQLITE_BUSY: database is locked"), "Try again."), "Try again.");
});
