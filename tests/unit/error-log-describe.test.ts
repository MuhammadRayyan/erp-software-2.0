import assert from "node:assert/strict";
import { test } from "node:test";
import { describeLog, describePath } from "../../src/core/logging/describe-log";
import { actionErrorMessage, setActionErrorReporter } from "../../src/lib/action-result";

test("error log entries are described in plain words with the page they happened on", () => {
  const render = describeLog({
    level: "error",
    message: "Unhandled error in render (/b/[businessId]/sales/invoices/[invoiceId]): no such column: subject",
    metadataJson: JSON.stringify({ path: "/b/0b7c5d6e-1111-2222-3333-444455556666/sales/invoices/9f8e7d6c-1111-2222-3333-444455556666" }),
  });
  assert.equal(render.title, "A page failed to load");
  assert.match(render.cause ?? "", /missing an update/);
  assert.equal(render.where, "Sales › invoices");

  const action = describeLog({ level: "error", message: "Action failed: UNIQUE constraint failed: customers.code" });
  assert.equal(action.title, "An action failed");
  assert.match(action.cause ?? "", /unique/i);

  assert.equal(describeLog({ level: "warn", message: "Memory usage high" }).title, "Memory usage high");
  assert.equal(describePath("/b/abc/settings/form-defaults"), "Settings › form defaults");
});

test("unexpected action errors are reported; plain messages and redirects are not", () => {
  const reported: unknown[] = [];
  setActionErrorReporter((error) => reported.push(error));
  try {
    assert.equal(actionErrorMessage(new Error("SQLITE_BUSY: database is locked"), "Could not save."), "Could not save.");
    assert.equal(actionErrorMessage(new TypeError("x is not a function"), "Could not save."), "Could not save.");
    assert.equal(actionErrorMessage(new Error("Enter a name."), "Could not save."), "Enter a name.");
    const redirect = Object.assign(new Error("NEXT_REDIRECT"), { digest: "NEXT_REDIRECT;replace;/login;307;" });
    actionErrorMessage(redirect, "Could not save.");
    assert.equal(reported.length, 2);
  } finally {
    setActionErrorReporter(() => undefined);
  }
});
