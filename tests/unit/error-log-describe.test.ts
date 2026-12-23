import assert from "node:assert/strict";
import { test } from "node:test";
import { describeLog, describePath, hideServerPaths, logReference, redactLogEntry } from "../../src/core/logging/describe-log";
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
  const updating = describeLog({ level: "error", message: 'Unhandled error in render (/x): Invariant: The client reference manifest for route "/b/[businessId]/purchases" does not exist. This is a bug in Next.js.' });
  assert.match(updating.cause ?? "", /being updated/);
  assert.match(describeLog({ level: "error", message: "column total does not exist" }).cause ?? "", /missing an update/);
  assert.match(action.cause ?? "", /unique/i);

  assert.equal(describeLog({ level: "warn", message: "Memory usage high" }).title, "Memory usage high");
  assert.equal(describePath("/b/abc/settings/form-defaults"), "Settings › form defaults");
});

test("business administrators get a reference, never server paths or stacks", () => {
  assert.equal(
    hideServerPaths("ENOENT: no such file or directory, open '/home/ubuntu/projects/erp/data/businesses/abc/business.db'"),
    "ENOENT: no such file or directory, open 'business.db'",
  );
  assert.equal(hideServerPaths("at run (file:///app/.next/server/chunks/12.js:4:5)"), "at run (12.js:4:5)");
  assert.equal(hideServerPaths("at C:\\Users\\me\\erp\\file.ts:3:1"), "at file.ts:3:1");
  // App routes and ordinary text are left alone.
  assert.equal(hideServerPaths("Unhandled error in render (/b/[businessId]/settings/data): boom"), "Unhandled error in render (/b/[businessId]/settings/data): boom");
  assert.equal(hideServerPaths(""), "");

  const title = describeLog({ level: "error", message: "ENOENT: no such file or directory, open '/var/lib/erp/x.pdf'" }).title;
  assert.equal(title, "ENOENT: no such file or directory, open 'x.pdf'");

  const stored = {
    id: "row-1",
    level: "error",
    traceId: null,
    message: "Unhandled error in render (/b/[businessId]/sales): ENOENT '/home/ubuntu/erp/data/a.db'",
    metadataJson: JSON.stringify({
      path: "/b/abc/sales/invoices",
      digest: "12345",
      secret: "kept off the page",
      error: { name: "Error", message: "ENOENT '/home/ubuntu/erp/data/a.db'", stack: "Error\n    at /home/ubuntu/erp/src/x.ts:1:1" },
    }),
  };
  const redacted = redactLogEntry(stored);
  assert.doesNotMatch(redacted.message + (redacted.metadataJson ?? ""), /\/home\/|stack|secret/);
  assert.equal(redacted.message, "Unhandled error in render (/b/[businessId]/sales): ENOENT 'a.db'");
  assert.deepEqual(JSON.parse(redacted.metadataJson ?? "{}"), {
    path: "/b/abc/sales/invoices",
    digest: "12345",
    error: { message: "ENOENT 'a.db'" },
  });
  assert.deepEqual(describeLog(redacted), describeLog(stored));
  assert.equal(redactLogEntry({ message: "x", metadataJson: null }).metadataJson, null);
  assert.equal(redactLogEntry({ message: "x", metadataJson: "not json" }).metadataJson, null);

  // Reference: trace id, else the digest, else the row id.
  assert.equal(logReference({ ...stored, traceId: "abc123" }), "abc123");
  assert.equal(logReference(stored), "12345");
  assert.equal(logReference(redacted), "12345");
  assert.equal(logReference({ id: "row-2", traceId: null, metadataJson: null }), "row-2");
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

test("server paths of every shape are hidden; app routes and plain text stay", () => {
  const cases: Array<[string, string]> = [
    ["at /erp/app/.next/server/x.js:12:3", "at x.js:12:3"],
    ["/nix/store/abc/bin/node failed", "node failed"],
    ["open ./data/businesses/abc/business.db", "open business.db"],
    ["read ../secret/key.pem", "read key.pem"],
    ["\\\\server\\share\\file.txt missing", "file.txt missing"],
    ["webpack-internal:///(rsc)/./src/modules/x.ts", "x.ts"],
    ["Cannot find module 'node_modules/foo/index.js'", "Cannot find module 'index.js'"],
    ["Page /b/123/sales/invoices failed", "Page /b/123/sales/invoices failed"],
    ["GET /api/businesses/1/x 500", "GET /api/businesses/1/x 500"],
    ["Rate 5/100 and 1/2", "Rate 5/100 and 1/2"],
  ];
  for (const [input, expected] of cases) assert.equal(hideServerPaths(input), expected, input);
});

test("a redacted entry keeps one line of message, and page addresses lose their query", () => {
  const redacted = redactLogEntry({
    message: "Boom /home/u/a.ts\n    at x (/home/u/b.ts:1:2)",
    metadataJson: JSON.stringify({ path: "/b/1/sales?token=secret", error: { message: "inner /srv/x/y.ts\nstack line", stack: "s" }, extra: 1 }),
  });
  assert.equal(redacted.message, "Boom a.ts");
  assert.deepEqual(JSON.parse(redacted.metadataJson ?? "{}"), { path: "/b/1/sales", error: { message: "inner y.ts" } });
});
